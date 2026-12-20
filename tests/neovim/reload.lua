local root = vim.env.XPH_NVIM_PROJECT
vim.opt.runtimepath:prepend(vim.env.XPH_NVIM_RUNTIME)
vim.cmd('filetype plugin on')
local logs = {}
vim.lsp.handlers['window/logMessage'] = function(_, result)
  table.insert(logs, result.message)
end
local fallback = { command = 'xph-test-fallback' }
require('xph').setup({
  cmd = { vim.env.XPH_NVIM_NODE, vim.env.XPH_NVIM_CLI, 'lsp' },
  -- Neovim's default depends on the system: without it, the plugin reports the change.
  capabilities = {
    workspace = { didChangeWatchedFiles = { dynamicRegistration = vim.env.XPH_NVIM_WATCH == '1' } },
  },
  init_options = { phpLanguageServerFallback = fallback },
})
vim.cmd.edit(root .. '/Page.xph')
local page = vim.api.nvim_get_current_buf()
assert(vim.wait(5000, function()
  local client = vim.lsp.get_clients({ bufnr = page })[1]
  return client and client.initialized
end), 'the client did not start')
assert(vim.b[page].xph_target == 'js')
local client = vim.lsp.get_clients({ bufnr = page })[1]
assert(client.config.init_options.phpLanguageServerFallback.command == fallback.command)
-- Let a file watcher start.
vim.wait(500)

vim.cmd.split(root .. '/xph.config.ts')
vim.api.nvim_buf_set_lines(0, 0, -1, false, { "export default { target: 'php', srcDir: '.' };" })
vim.cmd('silent write')
assert(vim.b[page].xph_target == 'php', 'the target was not read again')
assert(vim.wait(5000, function()
  return vim.tbl_contains(logs, 'Config reloaded.')
end), 'the server did not reload: ' .. vim.inspect(logs))
-- The server now runs the PHP server it was given while the target was js.
assert(vim.wait(5000, function()
  return table.concat(logs, '\n'):find('xph-test-fallback', 1, true) ~= nil
end), 'the fallback did not start: ' .. vim.inspect(logs))
vim.wait(300)
local reloads = vim.tbl_filter(function(message)
  return message == 'Config reloaded.'
end, logs)
assert(#reloads == 1, 'reloaded ' .. #reloads .. ' times')
vim.cmd('qa!')
