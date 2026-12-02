/**
 * 演示模式（?mock=1）下替代 Tauri 事件的最小分发器：`ai-event`、`ai-data-changed` 和 `local-refresh`
 * 在浏览器里由 mock-bridge 直接发出，界面通过 `subscribeAiEvent` 订阅。生产构建不包含这个文件。
 */
type Listener = (payload: unknown) => void;

const listeners = new Map<string, Set<Listener>>();

export function emitMockEvent(event: string, payload: unknown) {
  for (const listener of listeners.get(event) ?? []) listener(payload);
}

export function subscribeMockEvent(event: string, listener: Listener): () => void {
  const set = listeners.get(event) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(event, set);
  return () => {
    set.delete(listener);
  };
}
