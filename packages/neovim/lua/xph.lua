local M = {}

---The project's `target` from xph.config.ts, read as a literal: nil when computed or unreadable.
---@param root string
---@return string?
local function target(root)
  local ok, lines = pcall(vim.fn.readfile, root .. '/xph.config.ts')
  if not ok then
    return nil
  end
  return table.concat(lines, '\n'):match('[{,%s]target%s*:%s*[\'"`](%w+)[\'"`]')
end

---Apply a saved xph.config.ts to the open components of its project.
---@param path string
---@param name string
---@param treesitter? boolean
local function config_saved(path, name, treesitter)
  local root = vim.fs.dirname(path)
  for _, client in ipairs(vim.lsp.get_clients({ name = name })) do
    -- Neovim does not watch files for servers on Linux. Elsewhere the server already hears of this.
    local watched = vim.tbl_get(client.capabilities, 'workspace', 'didChangeWatchedFiles', 'dynamicRegistration')
    if client.root_dir == root and not watched then
      client:notify('workspace/didChangeWatchedFiles', {
        changes = { { uri = vim.uri_from_fname(path), type = vim.lsp.protocol.FileChangeType.Changed } },
      })
    end
  end
  local current = target(root)
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_loaded(bufnr)
      and vim.bo[bufnr].filetype == 'xph'
      and (vim.fs.root(bufnr, 'xph.config.ts') or vim.b[bufnr].xph_root) == root
      and vim.b[bufnr].xph_target ~= current then
      vim.b[bufnr].xph_target = current
      if treesitter then
        vim.treesitter.stop(bufnr)
        require('xph.treesitter').start(bufnr)
      end
    end
  end
end

---Enable the xph language server. Requires Neovim 0.11+ and xph on PATH.
---@param opts? vim.lsp.ClientConfig|{treesitter: boolean, php: boolean, rust: boolean, go: boolean}
function M.setup(opts)
  if vim.fn.has('nvim-0.11') == 0 then
    error('xph requires Neovim 0.11 or newer')
  end
  opts = opts or {}
  vim.filetype.add({ extension = { xph = 'xph' } })
  local lsp_opts = vim.deepcopy(opts)
  lsp_opts.treesitter = nil
  lsp_opts.php = nil
  lsp_opts.rust = nil
  lsp_opts.go = nil
  local group = vim.api.nvim_create_augroup('xph_lsp', { clear = true })
  ---The project of the component that was open last.
  local last_root
  ---The directory of a component's config. One of a package has none, and is the project's that uses it.
  local function project(bufnr)
    return vim.fs.root(bufnr, 'xph.config.ts') or last_root or vim.fs.root(vim.fn.getcwd(), 'xph.config.ts')
  end
  local function attach(bufnr)
    if vim.bo[bufnr].filetype ~= 'xph' or vim.api.nvim_buf_get_name(bufnr) == '' then
      return
    end
    local config_root = project(bufnr)
    vim.b[bufnr].xph_root = config_root
    local root = config_root
      or vim.fs.root(bufnr, { 'package.json', '.git' })
      or vim.fs.dirname(vim.api.nvim_buf_get_name(bufnr))
    vim.b[bufnr].xph_target = config_root and target(config_root) or nil
    if opts.treesitter then
      require('xph.treesitter').start(bufnr)
    end
    local config = vim.tbl_deep_extend('force', {
      name = 'xph',
      cmd = { 'xph', 'lsp' },
      root_dir = root,
      -- The CLI loads xph.config.ts relative to its working directory.
      cmd_cwd = root,
    }, lsp_opts)
    -- The server starts one of these, for the target, without a languageServer in xph.config.ts.
    -- It gets them all because the target can change while it runs.
    local fallbacks = {}
    for _, language in ipairs({ 'php', 'rust', 'go' }) do
      if opts[language] ~= false then
        fallbacks[language .. 'LanguageServerFallback'] = require('xph.' .. language).detect(root)
      end
    end
    if next(fallbacks) then
      config.init_options = vim.tbl_extend('force', fallbacks, config.init_options or {})
    end
    vim.lsp.start(config, { bufnr = bufnr })
  end
  vim.api.nvim_create_autocmd('FileType', {
    group = group,
    pattern = 'xph',
    callback = function(event)
      attach(event.buf)
    end,
  })
  vim.api.nvim_create_autocmd('BufEnter', {
    group = group,
    callback = function(event)
      last_root = vim.b[event.buf].xph_root or last_root
    end,
  })
  vim.api.nvim_create_autocmd('BufWritePost', {
    group = group,
    pattern = 'xph.config.ts',
    callback = function(event)
      local path = vim.fs.normalize(vim.api.nvim_buf_get_name(event.buf))
      config_saved(path, lsp_opts.name or 'xph', opts.treesitter)
    end,
  })
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_loaded(bufnr) then
      attach(bufnr)
    end
  end
  last_root = vim.b.xph_root or last_root
end

return M
