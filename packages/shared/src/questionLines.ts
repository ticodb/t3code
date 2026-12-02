export function hasQuestionLine(text: string): boolean {
  let fence: string | undefined;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (fence !== undefined) {
      if (line.startsWith(fence) && /^(`+|~+)$/.test(line)) {
        fence = undefined;
      }
      continue;
    }
    const body = line.replace(/^(?:(?:[-+*]|\d+[.)])\s+)+/, "");
    if (body.startsWith(">")) continue;

    const openingFence = /^(`{3,}(?![^`]*`)|~{3,})/.exec(body);
    if (openingFence) {
      fence = openingFence[0];
      continue;
    }

    const question = body.replace(/^[*_]+|[*_]+$/g, "").trim();
    if (/^¿|[?？]$/.test(question)) return true;
  }
  return false;
}
