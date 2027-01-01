import { IntlMessageFormat } from "intl-messageformat";
import { expect, test } from "vitest";

import messages from "./zh-TW.json";

// Fork: checks every label generator text. The three tips this test named were
// removed from the translation upstream, which broke the type check.
test("label generator texts are valid ICU messages", () => {
  const texts = Object.values(messages.reports.label_generator).filter(text => typeof text === "string");
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(() => new IntlMessageFormat(text, "zh-TW").format({ max: 1, count: 1 })).not.toThrow();
  }
});
