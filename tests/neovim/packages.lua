local root = vim.env.XPH_NVIM_PROJECT
vim.opt.runtimepath:prepend(vim.env.XPH_NVIM_RUNTIME)
vim.cmd('filetype plugin on')
-- The project that Neovim starts in is the one of a component opened first.
vim.cmd.cd(root .. '/other')
require('xph').setup({ cmd = { vim.env.XPH_NVIM_NODE, vim.env.XPH_NVIM_CLI, 'lsp' } })

---Open a file, and return the project and the target it gets once it is checked.
local function open(path)
  local checked = false
  local id = vim.api.nvim_create_autocmd('DiagnosticChanged', {
    callback = function()
      checked = true
    end,
  })
  vim.cmd.edit(root .. path)
  if vim.bo.filetype ~= 'xph' then
    vim.api.nvim_del_autocmd(id)
    return
  end
  assert(vim.wait(8000, function()
    return checked
  end), path .. ' was not checked')
  vim.api.nvim_del_autocmd(id)
  local clients = vim.lsp.get_clients({ bufnr = 0 })
  assert(#clients == 1)
  local messages = vim.tbl_map(function(d)
    return d.message
  end, vim.diagnostic.get(0))
  -- Each component has one mistake, so that there is something to wait for.
  assert(#messages == 1 and messages[1]:find('missing', 1, true), vim.inspect(messages))
  return clients[1].root_dir:sub(#root + 1), vim.b.xph_target
end
local function expect(path, project, target)
  local got, language = open(path)
  assert(got == project and language == target, path .. ': ' .. vim.inspect({ got, language }))
end

expect('/ui/First.xph', '/other', 'php')
expect('/app/Page.xph', '/app', 'js')
-- By way of its index file, as when going to a definition twice.
open('/ui/index.ts')
expect('/ui/Button.xph', '/app', 'js')
-- Its imports are of the package.
expect('/ui/Card.xph', '/app', 'js')
expect('/other/Page.xph', '/other', 'php')
vim.cmd.buffer(vim.fn.bufnr(root .. '/app/Page.xph'))
expect('/ui/Input.xph', '/app', 'js')
-- Dependencies of the package, by way of it.
expect('/ui/node_modules/own/Text.xph', '/app', 'js')
-- A project with a config above its node_modules is found by it.
expect('/app/node_modules/dep/node_modules/deeper/Text.xph', '/app', 'js')
-- A package with a config keeps it.
expect('/own/Button.xph', '/own', 'php')
assert(#vim.lsp.get_clients() == 3)
-- A component that is in no package of the project is not the project's, also when it is installed.
for path, directory in pairs({
  ['/unrelated/Page.xph'] = '/unrelated',
  ['/unrelated/node_modules/dep/Text.xph'] = '/unrelated/node_modules/dep',
}) do
  vim.cmd.buffer(vim.fn.bufnr(root .. '/app/Page.xph'))
  vim.cmd.edit(root .. path)
  assert(vim.b.xph_root == nil and vim.b.xph_target == nil, path)
  for _, client in ipairs(vim.lsp.get_clients({ bufnr = 0 })) do
    assert(client.root_dir == root .. directory, client.root_dir)
  end
end
vim.cmd('qa!')
