// This adapter has no production paths, DSH imports, network calls or memory tools.
export function reply(text) {
  return { text: `模拟回复：${text}`, source: 'mock', modelTokens: 0 };
}
