// How real lessons are going, from exported backend logs. Reads only what it
// is given, connects to nothing, and prints no names or ids.
//
//   node scripts/classroomFieldReport.js backend-logs.txt
//   some-export-command | node scripts/classroomFieldReport.js
import fs from "node:fs";
import readline from "node:readline";
import { parseClassroomEvent, summarizeClassroomEvents } from "../src/observability/classroomFieldReport.js";

const input = process.argv[2] ? fs.createReadStream(process.argv[2]) : process.stdin;
const events = [];
for await (const line of readline.createInterface({ input })) {
  const event = parseClassroomEvent(line);
  if (event) events.push(event);
}
const summary = summarizeClassroomEvents(events);
console.log(JSON.stringify(summary, null, 2));
console.error([
  "",
  "Joins are timed from opening the call to entering it; hearing and seeing",
  "each other takes a little longer. Interruptions include the network outage",
  "itself. Someone whose page closed during one is never counted as restored.",
  summary.joins.enoughData && summary.interruptions.enoughData
    ? "There are at least 30 joins and 30 interruptions."
    : "Fewer than 30 joins or 30 interruptions: too few to judge against the targets.",
].join("\n"));
