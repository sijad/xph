local M = {}

local function backend(config)
  if not config or type(config.cmd) ~= 'table' or type(config.cmd[1]) ~= 'string' then
    return nil
  end
  -- Resolve Mason's PATH inside Neovim, before handing the command to Node.
  local command = vim.fn.exepath(config.cmd[1])
  if command == '' then
    return nil
  end
  local settings = vim.deepcopy(config.settings)
  return {
    command = command,
    args = vim.list_slice(config.cmd, 2),
    -- The editor's rust-analyzer settings, such as cargo features, apply here too.
    initializationOptions = vim.deepcopy(config.init_options)
      or (settings and vim.deepcopy(settings['rust-analyzer'])),
    settings = settings,
  }
end

---Find the rust-analyzer the editor runs, for Rust server blocks. xph starts it only in Rust projects.
function M.detect(root)
  for _, client in ipairs(vim.lsp.get_clients({ name = 'rust_analyzer' })) do
    local client_root = client.config.root_dir
    if type(client_root) == 'string'
      and (root == client_root or vim.startswith(client_root, root .. '/') or vim.startswith(root, client_root .. '/')) then
      local found = backend(client.config)
      if found then
        return found
      end
    end
  end
  -- Looking up this config also loads lsp/rust_analyzer.lua from nvim-lspconfig.
  local found = backend(vim.lsp.config.rust_analyzer)
  if found then
    return found
  end
  local command = vim.fn.exepath('rust-analyzer')
  if command ~= '' then
    return { command = command, args = {} }
  end
end

return M
