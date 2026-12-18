local M = {}

---The project's `target` from xph.config.ts; 'php' when unset or unreadable.
---A literal read: a computed target falls back to 'php'.
---@param root string
---@return string
local function target(root)
  local ok, lines = pcall(vim.fn.readfile, root .. '/xph.config.ts')
  if not ok then
    return 'php'
  end
  return table.concat(lines, '\n'):match('[{,%s]target%s*:%s*[\'"`](%w+)[\'"`]') or 'php'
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
  local function attach(bufnr)
    if vim.bo[bufnr].filetype ~= 'xph' or vim.api.nvim_buf_get_name(bufnr) == '' then
      return
    end
    local config_root = vim.fs.root(bufnr, 'xph.config.ts')
    local root = config_root
      or vim.fs.root(bufnr, { 'package.json', '.git' })
      or vim.fs.dirname(vim.api.nvim_buf_get_name(bufnr))
    vim.b[bufnr].xph_target = config_root and target(config_root) or 'php'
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
    if opts.php ~= false and not (config.init_options or {}).phpLanguageServer then
      config.init_options = config.init_options or {}
      config.init_options.phpLanguageServerFallback = config.init_options.phpLanguageServerFallback
        or require('xph.php').detect(root)
    end
    -- The server starts it only for a Rust target without rust.languageServer in xph.config.ts.
    if opts.rust ~= false and vim.b[bufnr].xph_target == 'rust' then
      config.init_options = config.init_options or {}
      config.init_options.rustLanguageServerFallback = config.init_options.rustLanguageServerFallback
        or require('xph.rust').detect(root)
    end
    -- Likewise gopls, only for a Go target without go.languageServer in xph.config.ts.
    if opts.go ~= false and vim.b[bufnr].xph_target == 'go' then
      config.init_options = config.init_options or {}
      config.init_options.goLanguageServerFallback = config.init_options.goLanguageServerFallback
        or require('xph.go').detect(root)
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
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_loaded(bufnr) then
      attach(bufnr)
    end
  end
end

return M
