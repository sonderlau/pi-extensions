-- In-memory Rime files: no user configuration or input method is touched.
local files, now = {}, 1700000000
local directory = os.getenv("HOME") .. "/Library/Rime/"
local request_path = directory .. "pi-ime-window.request"
local state_path = directory .. "pi-ime-window.state"
io.open = function(path, mode)
  if mode == "r" and not files[path] then return nil end
  if mode == "w" then files[path] = "" end
  return {
    read = function() return files[path]:match("([^\n]+)") end,
    lines = function() return files[path]:gmatch("([^\n]+)") end,
    write = function(_, text) files[path] = files[path] .. text end,
    close = function() end,
  }
end
os.remove = function(path) files[path] = nil end
os.time = function() return now end
local ime = dofile(arg[1])
local ctx = { ascii = false }
function ctx:get_option() return self.ascii end
function ctx:set_option(_, value) self.ascii = value end
function ctx:is_composing() return false end
local session = {}
local function request(name, owner, epoch, age)
  local line = string.format("%s %d %s %d\n", name, (now - (age or 0)) * 1000, owner, epoch)
  files[request_path] = line
  files[directory .. "pi-ime-focus-" .. owner] = line
end
local function apply() return ime.apply_request(ctx, session) end

request("browse", "aa", 1)
assert(apply() and ctx.ascii, "browse defaults to English")
request("comment", "aa", 1)
assert(apply() and not ctx.ascii, "comment defaults to Chinese")
ctx.ascii = true
ime.remember_live(ctx, session)
request("browse", "aa", 1)
assert(apply() and ctx.ascii)
request("comment", "aa", 1)
assert(apply() and ctx.ascii, "manual toggle is remembered")

-- Leaving this agent revokes its lease; another app cannot update its preference.
files[directory .. "pi-ime-focus-aa"] = nil
ctx.ascii = false
local saved = files[state_path]
ime.remember_live(ctx, session)
assert(files[state_path] == saved)
request("comment", "aa", 2)
assert(apply() and ctx.ascii, "return must not save another app's mode as comment")

request("browse", "aa", 2)
files[directory .. "pi-ime-focus-aa"] = nil
assert(not apply(), "revoked request is ignored")
request("browse", "aa", 2, 3)
assert(not apply(), "stale request is ignored")
request("browse", "aa", 2, -1)
assert(not apply(), "future request is ignored")
files[request_path] = "browse 1700000000\n"
assert(not apply(), "legacy request cannot bypass the focus check")
files[request_path] = "browse 1700000000000 ../../escape 1\n"
assert(not apply(), "invalid owner is rejected")

request("browse", "bb", 1)
files[directory .. "pi-ime-focus-aa"] = nil
assert(apply(), "revoking agent A cannot revoke agent B")
assert(not apply(), "request is consumed once")
ctx.ascii = false
saved = files[state_path]
ime.remember_live(ctx, {})
assert(files[state_path] == saved, "another Rime session cannot change this preference")
request("prompt", "bb", 1)
assert(apply() and not ctx.ascii, "original prompt mode is restored")
print("IME lease, expiry, owner, focus-return and manual-toggle checks passed")
