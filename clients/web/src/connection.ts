export type ConnectionState = 'connected' | 'reconnecting' | 'network-offline' | 'computer-offline' | 'auth-expired' | 'tunnel-error' | 'dsh-unavailable' | 'auth-service';

export class ApiError extends Error {
  constructor(public kind: ConnectionState, message: string, public status = 0) { super(message); }
}

export function retryDelay(failures: number, random = Math.random): number {
  return Math.round(Math.min(30000, 1000 * 2 ** Math.min(Math.max(failures - 1, 0), 5)) * (0.8 + random() * 0.4));
}

export function connectionFailure(error: unknown): ConnectionState {
  if (error instanceof ApiError) return error.kind;
  return navigator.onLine === false ? 'network-offline' : 'reconnecting';
}

export const connectionLabels: Record<ConnectionState, string> = {
  connected: '本地连接正常', reconnecting: '正在重连', 'computer-offline': '暂时连不上电脑', 'network-offline': '网络离线',
  'auth-expired': '登录已失效', 'tunnel-error': '通信通道暂时异常',
  'dsh-unavailable': '角色暂时不可用', 'auth-service': '登录服务暂时不可用'
};
