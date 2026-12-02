import { expect, it } from "vite-plus/test";
import { hasQuestionLine } from "./questionLines.ts";

it.each([
  ["Next steps\n1. **Should we ship?**\n2. Run the tests.", true],
  ["* _¿Cuándo empezamos?_", true],
  ["1) 你准备好了吗？", true],
  ["¿Empezamos mañana", true],
  ["```text\nIs this code?\n```", false],
  ["```inline code```\nCan we ship?", true],
  ["~~~~\n~~~\nStill inside the fence?\n~~~~\nOrdinary text.", false],
  ["````\n```\nStill inside?\n````\nNow can we ship?", true],
  ["> **Should we ship?**\n- > ¿Qué opinas?", false],
  ["Details: https://example.com/?query=abc", false],
  ["", false],
])("detects question-shaped lines in %j", (text, expected) => {
  expect(hasQuestionLine(text)).toBe(expected);
});
