import test from "node:test";
import assert from "node:assert/strict";
import { feedbackHasContent } from "../../src/services/feedbackContent.js";

const wrap = (report) =>
  ["Structured session recap", "Vocabulary: 0", "[[SPEEXIFY_FEEDBACK_REPORT_V1]]", JSON.stringify(report), "[[/SPEEXIFY_FEEDBACK_REPORT_V1]]"].join("\n");

test("empty feedback can't be published, even inside the structured report", () => {
  assert.equal(feedbackHasContent({}), false);
  assert.equal(feedbackHasContent({ messageToLearner: "  ", futureSteps: "" }), false);
  assert.equal(feedbackHasContent({ commentsOnSession: wrap({ version: 1, summary: "", futureSteps: "", items: [] }) }), false);
  assert.equal(
    feedbackHasContent({ commentsOnSession: wrap({ version: 1, items: [{ type: "note", prompt: " ", response: "" }] }) }),
    false
  );
});

test("any real line of feedback counts", () => {
  assert.equal(feedbackHasContent({ messageToLearner: "Great work today" }), true);
  assert.equal(feedbackHasContent({ futureSteps: "Past simple" }), true);
  assert.equal(feedbackHasContent({ commentsOnSession: "Plain old comments" }), true);
  assert.equal(
    feedbackHasContent({ commentsOnSession: wrap({ version: 1, items: [{ type: "grammar", prompt: "I go yesterday", response: "I went yesterday" }] }) }),
    true
  );
  assert.equal(feedbackHasContent({ commentsOnSession: wrap({ version: 1, summary: "Good", items: [] }) }), true);
});
