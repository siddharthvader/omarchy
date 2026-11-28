import { provider } from "./llm/src/kernel/providers/openai-compatible.js";

export function insist(test, message) {
  if (!test) throw new Error(message);
}
const badNames = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);
export const fieldName = (key) =>
  typeof key === "string" &&
  /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(key) &&
  !badNames.has(key);
export function checkRows(rows) {
  insist(
    Array.isArray(rows) && rows.length <= 200,
    "A context supports up to 200 records.",
  );
  const fields = Object.create(null);
  for (const row of rows) {
    insist(
      row && typeof row === "object" && !Array.isArray(row),
      "Each record must be an object.",
    );
    insist(Object.keys(row).length > 0, "Records need at least one field.");
    for (const [k, v] of Object.entries(row)) {
      insist(
        fieldName(k),
        "Field names must start with a letter and use letters, digits, dashes or underscores.",
      );
      insist(
        ["string", "number", "boolean"].includes(typeof v) &&
          (typeof v !== "number" || Number.isFinite(v)) &&
          String(v).length <= 1800,
        "Use text, a finite number or a boolean for each field.",
      );
      insist(
        !fields[k] || fields[k] === typeof v,
        "Keep the type of each field consistent.",
      );
      fields[k] = typeof v;
    }
  }
  insist(
    Object.keys(fields).length <= 12 &&
      Buffer.byteLength(JSON.stringify(rows)) <= 400000,
    "The record set exceeds the workspace limits.",
  );
  return fields;
}
const string = { type: "string" };
function object(properties) {
  return {
    type: "object",
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}
const one = (values) => ({ type: "string", enum: [...new Set(values)] });
export function grammar(fields) {
  const names = Object.keys(fields),
    numeric = names.filter((k) => fields[k] === "number");
  const operations = [
    object({
      kind: one(["select"]),
      columns: { type: "array", minItems: 1, maxItems: 12, items: one(names) },
    }),
    object({ kind: one(["count"]), group: one(["", ...names]) }),
  ];
  if (numeric.length)
    operations.push(
      object({
        kind: one(["sum"]),
        field: one(numeric),
        group: one(["", ...names]),
      }),
    );
  return object({
    operation: { anyOf: operations },
    filters: {
      type: "array",
      maxItems: 4,
      items: object({
        field: one(names),
        value: { type: "string", maxLength: 120 },
      }),
    },
    sort: one(["", ...names, "total"]),
    direction: one(["asc", "desc"]),
    display: one(["table", "list", "gallery"]),
    title: { type: "string", minLength: 1, maxLength: 80 },
  });
}
function compile(intent, fields) {
  const op = intent.operation;
  const select = op.kind === "select";
  const group = select ? "" : op.group;
  const columns = select
    ? [...new Set(op.columns)]
    : [...(group ? [group] : []), "total"];
  if (
    select &&
    intent.display === "gallery" &&
    Object.hasOwn(fields, "asset") &&
    !columns.includes("asset")
  )
    columns.push("asset");
  return validate(
    {
      title: intent.title,
      columns,
      filters: intent.filters,
      group,
      measure: select ? "none" : op.kind,
      numeric: op.kind === "sum" ? op.field : "",
      sort: intent.sort,
      direction: intent.direction,
      display: intent.display,
    },
    fields,
  );
}
export function validate(program, fields) {
  const p = program,
    keys = [
      "title",
      "columns",
      "filters",
      "group",
      "measure",
      "numeric",
      "sort",
      "direction",
      "display",
    ];
  insist(
    p &&
      typeof p === "object" &&
      keys.every((k) => Object.hasOwn(p, k)) &&
      Object.keys(p).length === keys.length,
    "Invalid capability structure.",
  );
  insist(
    typeof p.title === "string" && p.title.trim() && p.title.length <= 80,
    "Invalid view title.",
  );
  insist(
    ["none", "count", "sum"].includes(p.measure) &&
      ["asc", "desc"].includes(p.direction) &&
      ["table", "list", "gallery"].includes(p.display),
    "Unknown operation or presentation.",
  );
  const exists = (k) => typeof k === "string" && Object.hasOwn(fields, k);
  insist(
    Array.isArray(p.filters) &&
      p.filters.length <= 4 &&
      p.filters.every(
        (f) =>
          f &&
          Object.keys(f).length === 2 &&
          exists(f.field) &&
          typeof f.value === "string" &&
          f.value.length <= 120,
      ),
    "Invalid filter.",
  );
  insist(p.group === "" || exists(p.group), "Unknown grouping field.");
  insist(
    p.measure !== "none" || (!p.group && !p.numeric),
    "A projection cannot group records.",
  );
  insist(
    p.measure === "sum" ? fields[p.numeric] === "number" : p.numeric === "",
    "Sum needs a numeric field.",
  );
  insist(
    !p.group || p.group !== "total",
    "The grouped total field is reserved.",
  );
  const output =
    p.measure === "none" ? p.columns : [...(p.group ? [p.group] : []), "total"];
  insist(
    Array.isArray(p.columns) &&
      p.columns.length >= 1 &&
      p.columns.length <= 12 &&
      new Set(p.columns).size === p.columns.length,
    "Invalid columns.",
  );
  insist(
    p.measure === "none"
      ? p.columns.every(exists)
      : JSON.stringify(p.columns) === JSON.stringify(output),
    "Columns must match the aggregation.",
  );
  insist(
    p.sort === "" || output.includes(p.sort),
    "Sort by a displayed column.",
  );
  return Object.fromEntries(keys.map((k) => [k, p[k]]));
}
export function plain(fields, title = "Records") {
  return {
    title,
    columns: Object.keys(fields),
    filters: [],
    group: "",
    measure: "none",
    numeric: "",
    sort: "",
    direction: "asc",
    display: "table",
  };
}
export async function synthesize(intent, fields, previous) {
  const system =
    "Generate a data query for the user's intent. Choose SELECT to show, compare, filter, sort or list individual records. Choose COUNT only if the user asks how many. Choose SUM only if the user asks to add numbers. The group field is empty unless grouping was requested. Filters are exact string equality and combine with AND. Boolean values are the strings true and false. Omit filters that the user did not ask for. Set sort to an empty string unless sorting was requested. For an aggregate, sort total means the computed total. A gallery shows individual photos and must include asset. A previous view gives context for a requested edit. Reply with one JSON object.";
  const messages = [
    { role: "system", content: system },
    {
      role: "user",
      content: JSON.stringify({
        fields: { name: "string", color: "string", asset: "string" },
        request: "Compare the blue samples as photos and show their names.",
      }),
    },
    {
      role: "assistant",
      content: JSON.stringify({
        operation: { kind: "select", columns: ["name", "color", "asset"] },
        filters: [{ field: "color", value: "blue" }],
        sort: "",
        direction: "asc",
        display: "gallery",
        title: "Blue samples",
      }),
    },
    {
      role: "user",
      content: JSON.stringify({
        fields: { category: "string", amount: "number", approved: "boolean" },
        request:
          "Sum approved amounts per category and rank the totals, highest first.",
      }),
    },
    {
      role: "assistant",
      content: JSON.stringify({
        operation: { kind: "sum", field: "amount", group: "category" },
        filters: [{ field: "approved", value: "true" }],
        sort: "total",
        direction: "desc",
        display: "table",
        title: "Approved amounts by category",
      }),
    },
    {
      role: "user",
      content: JSON.stringify({
        fields,
        previous: previous || null,
        request: intent,
      }),
    },
  ];
  let last;
  for (let i = 0; i < 2; i++) {
    const raw = await provider.generate(
      messages,
      {
        baseUrl: process.env.CONTEXT_MODEL_URL || "http://127.0.0.1:8352/v1",
        model: "Qwen2.5-3B-Instruct",
        apiKey: "local",
      },
      {
        maxTokens: 400,
        temperature: 0,
        responseFormat: {
          type: "json_schema",
          json_schema: {
            name: "context_program",
            strict: true,
            schema: grammar(fields),
          },
        },
      },
    );
    try {
      return compile(JSON.parse(raw), fields);
    } catch (error) {
      last = error;
      messages.push(
        { role: "assistant", content: raw },
        {
          role: "user",
          content: "Correct this validation error: " + error.message,
        },
      );
    }
  }
  throw last;
}
export function documentFor(context, p, rows) {
  const title = p.title;
  const component =
    p.display === "list"
      ? {
          type: "source-list",
          props: {
            title,
            sources: rows.map((row) => ({
              kind: "note",
              label: String(row[p.columns[0]] ?? "—").slice(0, 180) || "—",
              detail: p.columns
                .slice(1)
                .map((k) => k + " · " + String(row[k] ?? ""))
                .join("   ")
                .slice(0, 1500),
            })),
          },
        }
      : {
          type: "table",
          props: {
            title,
            columns: p.columns.map((key) => ({ key, label: key })),
            rows,
          },
        };
  return {
    version: "0.1",
    contextId: context.id,
    title,
    contextType: context.type,
    layout: { type: "stack", regions: [{ id: "result", component }] },
    suggestedActions: [],
  };
}
