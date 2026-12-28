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

---Whether files in a directory can import those of a file's package: one in a node_modules above
---the directory, or one that such a node_modules links to, as in a workspace.
---@param directory string
---@param file string
---@return boolean
local function has_package(directory, file)
  -- The outermost one: packages can have a node_modules of their own.
  local installed = vim.fs.normalize(file):match('^(.-)/node_modules/')
  installed = installed and vim.uv.fs_realpath(installed)
  local from = vim.uv.fs_realpath(directory)
  if installed and from and vim.fs.relpath(installed, from) then
    return true
  end
  local package = vim.fs.root(file, 'package.json')
  local ok, manifest = pcall(function()
    return vim.json.decode(table.concat(vim.fn.readfile(package .. '/package.json'), '\n'))
  end)
  local name = ok and type(manifest) == 'table' and manifest.name
  if type(name) ~= 'string' or name == '' then
    return false
  end
  local real = vim.uv.fs_realpath(package)
  while true do
    if vim.uv.fs_realpath(directory .. '/node_modules/' .. name) == real then
      return true
    end
    local parent = vim.fs.dirname(directory)
    if parent == directory then
      return false
    end
    directory = parent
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
  ---The project of the component that was open last, and the component's directory.
  local last_root, last_directory
  ---The directory of a component's config. One of a package has none, and is the project's that uses it.
  local function project(bufnr)
    local own = vim.fs.root(bufnr, 'xph.config.ts')
    if own then
      return own
    end
    local file = vim.api.nvim_buf_get_name(bufnr)
    if last_root and (has_package(last_root, file) or has_package(last_directory, file)) then
      return last_root
    end
    local cwd_root = vim.fs.root(vim.fn.getcwd(), 'xph.config.ts')
    return cwd_root and has_package(cwd_root, file) and cwd_root or nil
  end
  local function entered(bufnr)
    if vim.b[bufnr].xph_root then
      last_root = vim.b[bufnr].xph_root
      last_directory = vim.fs.dirname(vim.api.nvim_buf_get_name(bufnr))
    end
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
      entered(event.buf)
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
  entered(vim.api.nvim_get_current_buf())
end

return M
