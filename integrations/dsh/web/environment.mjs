export function canonicalTimeZone(value) {
  if (typeof value !== 'string' || value.length > 80 || !/^(?:UTC|[A-Za-z_+-]+\/[A-Za-z0-9_+\/-]+)$/.test(value)) return null;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; } catch { return null; }
}

export function currentEnvironment({ userTimeZone, lastInteractionAt, timeZoneSource } = {}, now = new Date()) {
  const zone = canonicalTimeZone(userTimeZone);
  const previous = typeof lastInteractionAt === 'string' && Number.isFinite(Date.parse(lastInteractionAt))
    && Date.parse(lastInteractionAt) <= now.getTime() ? new Date(lastInteractionAt).toISOString() : null;
  const parts = zone ? Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'long', hourCycle: 'h23' })
    .formatToParts(now).map(part => [part.type, part.value])) : null;
  return { currentTime: now.toISOString(), userTimeZone: zone, timeZoneSource: zone ? (timeZoneSource === 'device-settings' ? timeZoneSource : 'configured') : 'unknown',
    localDate: parts ? `${parts.year}-${parts.month}-${parts.day}` : null,
    localTime: parts ? `${parts.hour}:${parts.minute}:${parts.second}` : null, weekday: parts?.weekday || null,
    lastInteractionAt: previous, elapsedSinceLastInteractionSeconds: previous ? Math.floor((now.getTime() - Date.parse(previous)) / 1000) : null,
    source: 'server-system-clock-and-confirmed-message-timestamps', acquiredAt: now.toISOString() };
}

export const timeToolSchema = Object.freeze({ name: 'get_current_time', description: '读取当前系统UTC时间、用户设备设置的时区与当地日期星期；无副作用。',
  parameters: { type: 'object', properties: {}, additionalProperties: false } });
export const environmentText = environment => `[角色运行时环境：系统提供的即时数据，不是用户发言或长期记忆。仅在相关时自然使用，不要每轮报时或据此猜测情绪。精确时间可调用 get_current_time。]\n${JSON.stringify({ environment })}`;
