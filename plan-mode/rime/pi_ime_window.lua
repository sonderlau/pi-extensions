-- Companion to plan-mode/ime-window.ts; install in ~/Library/Rime/lua/.
local M = {}
local directory = os.getenv("HOME") .. "/Library/Rime/"
local request_path = directory .. "pi-ime-window.request"
local state_path = directory .. "pi-ime-window.state"
local contexts = setmetatable({}, { __mode = "k" })

local function read_line(path)
  local file = io.open(path, "r")
  if not file then return nil end
  local line = file:read("*l")
  file:close()
  return line
end

local function read_state()
  local state = { current = "prompt" }
  local file = io.open(state_path, "r")
  if not file then return state end
  for line in file:lines() do
    local key, value = line:match("^(%w+)=(.*)$")
    if key then state[key] = value end
  end
  file:close()
  return state
end

local function write_state(state)
  local file = io.open(state_path, "w")
  if not file then return end
  for _, key in ipairs({ "current", "owner", "epoch", "prompt", "browse", "comment" }) do
    if state[key] ~= nil then file:write(key .. "=" .. tostring(state[key]) .. "\n") end
  end
  file:close()
end

local function flag(ctx)
  return ctx:get_option("ascii_mode") and "1" or "0"
end

function M.apply_request(ctx, session)
  local line = read_line(request_path)
  if not line then return false end
  local name, timestamp, owner, epoch = line:match("^(%a+) (%d+) ([%x%-]+) (%d+)$")
  if name ~= "prompt" and name ~= "browse" and name ~= "comment" then return false end
  local age = os.time() - math.floor(tonumber(timestamp) / 1000)
  if age < 0 or age > 2 then return false end
  if read_line(directory .. "pi-ime-focus-" .. owner) ~= line then return false end
  os.remove(request_path)
  local state = read_state()
  -- Only save the previous window during an uninterrupted visit to this agent.
  if state.owner == owner and state.epoch == epoch and state.current ~= name then
    state[state.current] = flag(ctx)
  elseif state.current == "prompt" then
    state.prompt = flag(ctx)
  end
  if state[name] == nil then
    state[name] = name == "comment" and "0" or (name == "browse" and "1" or flag(ctx))
  end
  state.current, state.owner, state.epoch = name, owner, epoch
  write_state(state)
  contexts[session] = { line = line, owner = owner, epoch = epoch, name = name }
  if ctx:is_composing() then ctx:clear() end
  ctx:set_option("ascii_mode", state[name] == "1")
  return true
end

function M.remember_live(ctx, session)
  local active = contexts[session]
  if not active or active.name == "prompt" then return end
  if read_line(directory .. "pi-ime-focus-" .. active.owner) ~= active.line then return end
  local state = read_state()
  if state.owner ~= active.owner or state.epoch ~= active.epoch or state.current ~= active.name then return end
  state[active.name] = flag(ctx)
  write_state(state)
end

return M
