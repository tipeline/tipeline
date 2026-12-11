# Moving to zod 4 (plan)

Status: 2026-12-10. Done on branch `docs/zod-4-plan` (uncommitted): zod 4.6.7 everywhere,
`@vee-validate/zod` and the root `overrides` removed. The plan below was checked by running the
same schema shapes on zod 3.25.76 and zod 4.6.7 before anything changed; "What was done" at
the end says where the work went beyond it.

## The problem

`npm audit` reports [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
"Zod can exhaust memory while validating oversized constrained collections", for every zod
below 4.6.6. zod 3 won't get a fix. It is one of the 4 high-severity entries among the 36 that
keep the OpenSSF Scorecard's Vulnerabilities check at 0, and `@vee-validate/zod` is a second
one only because it pulls in zod 3.

It matters on its own too. Core checks every step's params with zod before the step runs,
including the schemas `buildPluginSchema` builds from a plugin's declaration, so values a
workflow or a hub plugin controls reach zod.

What uses zod today:

| Package | Declares | Files importing `zod` |
|---|---|---|
| `packages/schemas` | `zod ^3.25.76` | 46 |
| `apps/core` | `zod ^3.23.8` | 36 |
| `apps/desktop` | `zod ^3.25.76`, `@vee-validate/zod ^4.15.1` | 25 (15 also import `@vee-validate/zod`) |
| `packages/types` | `zod ^3.25.76` | 7 (all `z.custom`) |
| `packages/utils` | `zod ^3.25.76` | 1 (`projectMap.ts`) |
| `apps/server`, `apps/cli`, `packages/agent`, `packages/client`, `apps/mobile` | none | 0 |

Two corrections to what we assumed going in. No zod 4.15.1 is installed; 4.15.1 is the
version of `@vee-validate/zod`. And `packages/utils` lists zod as a dependency and a keyword,
not as a peer dependency.

The root `package.json` has `overrides: { "@vee-validate/zod": { "zod": "^3.23.8" } }`.

## Goals

- One zod in the tree, 4.6.7 or later, and no `@vee-validate/zod`.
- Hub plugins and catalog workflows see no difference: the same values are accepted and
  rejected, with the same messages, so `tipeline-catalog`'s `npm run check -- --strict`
  prints exactly what it prints today.
- The Desktop forms, the run log, the CLI and the Assistant show the same error text as today,
  in both languages.
- Anything that does change is a decision written down here, not something found later.

Not goals: adopting zod 4's new message wording, or tightening what schemas accept. Both
can come later as their own changes, with the snapshot tests from this plan showing exactly
what moved.

## Can it be done in stages?

No. It has to be one switch, done on one branch in package order.

- **`zod/v4` inside zod 3.25 doesn't help.** It is an early snapshot of zod 4 and behaves
  differently from 4.6.7. A one-argument `z.record(z.any())` throws there and works in 4.6.7,
  and union errors are reported differently. Work tested against it would need redoing. It
  also doesn't clear the advisory, which covers the whole 3.25.76 package.
- **`zod/v3` inside zod 4 is possible on paper:** bump to zod 4 and import `zod/v3` in the
  packages not yet moved. But schemas cross package lines all the time. Desktop forms
  compose schemas from `@tipeline/schemas`, Core enforces them, and the MCP SDK refuses a
  tool shape that mixes versions ("Mixed Zod versions detected in object shape"). Whether
  the advisory's fix also covers code reached through `zod/v3` isn't known. `npm audit`
  would go green either way, because it looks only at the version.
- **The order still matters inside the branch:** types → utils → schemas → core → desktop,
  each package's tests passing before the next one starts. Intermediate commits won't
  type-check across the whole repo, so the branch merges as a whole.

## What changes, and how each piece keeps its behaviour

Every behaviour claim below was checked by running it on 3.25.76 and 4.6.7. The scratch
scripts reimplement `orTemplateString`, `buildPluginSchema` and the shapes of the action
schemas, and print what each accepts, returns and reports.

### 1. Messages: keep zod 3's wording with one error map

zod 4 rewrites nearly every built-in message:

| Case | zod 3 | zod 4.6.7 |
|---|---|---|
| Missing field | `Required` | `Invalid input: expected string, received undefined` |
| Wrong type | `Expected number, received string` | `Invalid input: expected number, received string` |
| Number range | `Number must be less than or equal to 10` | `Too big: expected number to be <=10` |
| String length | `String must contain at least 3 character(s)` | `Too small: expected string to have >=3 characters` |
| Array min / `.nonempty()` | `Array must contain at least 1 element(s)` | `Too small: expected array to have >=1 items` |
| Integer | `Expected integer, received float` | `Invalid input: expected int, received number` |
| Enum | `Invalid enum value. Expected 'plain' \| 'html', received 'x'` | `Invalid option: expected one of "plain"\|"html"` |
| Literal | `Invalid literal value, expected "a"` | `Invalid input: expected "a"` |
| Pattern | `Invalid` | `Invalid string: must match pattern /^a$/` |
| URL / email | `Invalid url` / `Invalid email` | `Invalid URL` / `Invalid email address` |
| `.strict()` extra key | `Unrecognized key(s) in object: 'b'` | `Unrecognized key: "b"` |

**What changes:** a new `packages/schemas/src/zodMessages.ts` sets
`z.config({ customError })` with a function that returns zod 3's text for `invalid_type`,
`too_small`, `too_big`, `invalid_value`, `invalid_format` and `unrecognized_keys`, and
`undefined` (zod's own text) for everything else. `packages/schemas/src/index.ts` imports it,
so Core, Desktop and the catalog's `check` get it just by loading `@tipeline/schemas`.

**Checked:** a 40-line prototype on 4.6.7 reproduced the zod 3 text for all 15 cases tried,
including every row above.

**Side effect:** `z.config` applies to the whole zod copy in the process. That includes the
MCP SDK's own checks of tool arguments and `chromium-bidi`'s protocol parsing. Both would get
zod 3 wording too, which is harmless. The alternative, passing the map to every `parse` call,
would miss every caller that calls `safeParse` itself, the catalog among them.

### 2. Plugin fields: union errors must pick the same option as zod 3

`orTemplateString` (`packages/schemas/src/templateValidation.ts`) makes every typed field a
`z.union([concrete, templateString])`. When both options fail, zod 3 reported the first
option that failed for a reason other than its type. zod 4 reports
`invalid_union: Invalid input` whenever more than one option got past its type check. For
string-backed plugin fields, that means the useful message disappears:

| Plugin field, input | zod 3 | zod 4.6.7 |
|---|---|---|
| string `min: 2`, `"A"` | `String must contain at least 2 character(s)` | `Invalid input` |
| string `pattern`, `"ab"` | `Invalid` | `Invalid input` |
| date, `"nope"` | `must be a valid date` | `Invalid input` |
| number `max: 10`, `11` | `Number must be less than or equal to 10` | same issue, new wording (fixed by section 1) |
| number, `"n={{ a }}"` | `Must be a valid template string (e.g., {{ var }}, {= var =})` | same |

**What changes:** `orTemplateString` passes an `error` function to `z.union`. For an
`invalid_union` issue it returns the message of the first option whose issues aren't all
`invalid_type`, and otherwise `Invalid input`. That is zod 3's rule. A schema-level `error`
takes precedence over the global map.

**Checked:** with sections 1 and 2 together, the prototype printed the zod 3 message for every
plugin case above. What remains different is the issue `code` (`invalid_union` where zod 3
said `too_small` or `custom`). No code displays issue codes. `ActionError` stores them, but
the CLI's `printActionError` and Desktop show only `path` and `message`, and the catalog
prints `path: message`.

**Don't switch these fields to top-level formats.** `orTemplateString` picks the
embedded-template option with `schema instanceof z.ZodString`. `z.string().url()` is still a
`ZodString` in zod 4, but `z.url()` and `z.email()` are not, so moving
`api.ts`/`http.ts`'s `orTemplateString(z.string().url())` to `z.url()` would quietly stop
accepting `"{{ host }}/path"`. Keep the method forms. They're deprecated but stay, and they
accepted the same URLs and emails in every sample tried (localhost, ftp, mailto, file,
punycode; spaces, bare host and `a@b` rejected by both).

### 3. `required_error` and `invalid_type_error` (60 uses, 9 files)

zod 4 ignores both at runtime, with no error. The message they carried is lost, and the
field falls back to the default wording. Most of them are i18n keys that Desktop translates
(`task.name.required`, `app.version.invalid`, `variable.value.invalidNumber`), and Core's
`readableFormatErrors` turns them into sentences for the Assistant.

| File | Uses |
|---|---|
| `packages/schemas/src/Task.ts` | 21 |
| `packages/schemas/src/App.ts` | 10 |
| `packages/schemas/src/Form.ts` | 8 |
| `packages/schemas/src/Hub.ts` | 6 |
| `packages/schemas/src/Project.ts` | 5 |
| `packages/schemas/src/condition.ts` | 4 |
| `packages/schemas/src/Tag.ts` | 2 |
| `packages/schemas/src/Var.ts` | 2 (`z.coerce.number`) |
| `apps/desktop/src/components/forms/NewTaskForm.vue` | 2 |

**What changes:** a helper `fieldMessages({ required, invalid })` in `packages/schemas` that returns
`{ error: (iss) => iss.input === undefined ? required : invalid }`, used in place of each
pair. For `z.coerce.number` the bad input arrives as `NaN`, and the same function covers it.
TypeScript flags every old use, since the option no longer exists in the params type.

### 4. Records (48 one-argument calls, 1 with enum keys)

- **One argument:** `z.record(valueSchema)` must become `z.record(z.string(), valueSchema)`.
  It happens to run on 4.6.7 but isn't in the types. Sites: `App.ts` 15, `object.ts` 11,
  `api.ts` 10, `subtask.ts` 4, `string.ts` 2, `projectMap.ts` 2, and `Form.ts`, `ssh.ts`,
  `database.ts` and `McpServer.ts` one each. Watch `App.ts:314` and `App.ts:605`
  (`z.record(z.enum(APP_BADGE_COLORS))`): there the enum is the *value*, so they become
  `z.record(z.string(), z.enum(...))`, not enum-keyed records.
- **Enum keys:** `App.ts:1490`, `z.record(z.enum(events), actionListSchema)`, becomes
  exhaustive in zod 4. An app component listing only `click` would fail for lacking
  `change`. It becomes `z.partialRecord(...)`. Checked: `{ click: [] }` passes on zod 3 and
  fails on 4.6.7 with plain `z.record`.

### 5. Missing `z.any()` / `z.unknown()` keys now fail

From zod 4.4, an object key typed `z.any()` or `z.unknown()` is required: leaving it out
fails with `expected nonoptional`. zod 3 let it be absent. Checked on 4.6.7.

- About 29 direct fields in action schemas (`array.ts` 9, `string.ts`, `http.ts`,
  `variable.ts`, `api.ts`, `object.ts`, `browser.ts`, `Variable.ts`; `App.ts:133` and
  `App.ts:405`), plus `workbookAny()`, used 35 times in `spreadsheet.ts`.
- `buildPluginSchema`: a **required** plugin param of type `variable` is `z.any()` with no
  `.optional()`. Today a step can leave it out and still pass validation, and only fails
  when the plugin runs. Under zod 4 the step would fail before it starts.

**Decision for the migration:** keep zod 3's acceptance. These fields get `.optional()`
explicitly. Desktop's "required" marker comes from `ZodOptional` today, so where a field
shows as required, `fieldConfig` keeps it that way. Tightening them (a step missing its
`value` fails when saved instead of when run) is a reasonable follow-up, with the catalog
check showing what it would break.

### 6. Defaults

zod 4 changes `.default()` in two ways. The default is returned as-is without being parsed,
and a default inside `.optional()` is now applied.

| Schema, input `{}` | zod 3 | zod 4.6.7 |
|---|---|---|
| `z.coerce.number().default('5')` | `5` | `"5"` |
| `z.string().default('a').optional()` | `{}` | `{ s: "a" }` |
| `z.string().optional().default('a')` | `"a"` | same |
| `browser.launch` `headless` (preprocess, `.optional().default(true)`) | `true` | same |

- **Core actions:** they use their runtime schema's output (361 `runtime.validate` calls in
  34 action files). Every `.default()` there sits outside `.optional()`, and its value is
  already the output type, so nothing changes. TypeScript checks this: zod 4 types the
  default as the output type, so any mismatch fails to compile.
- **`buildPluginSchema`:** `base.default(def.default)` followed by `.optional()`, with
  `def.default` straight from the plugin's JSON (`"5"` for a number is legal). On zod 4 every
  non-required param with a default would show up in the output, unparsed. No code reads
  that output today. `ActionFactory` validates and keeps the original params,
  `flowValidation`, `PluginUpdateCheck` and the catalog use `success` and `issues`, and
  `pluginStore.getActionSchema` has no callers. It's still a published contract, so it stays
  as it was: non-required fields get no default (zod 3 never applied it there), and required
  fields use `.prefault(def.default)`, which parses the default as zod 3 did (checked:
  `"5"` → `5`).
- **Desktop:** `VariableBooleanForm.vue:29`, `z.boolean().default(false).optional()`, now
  fills in `false`. That is what the form means anyway; it's covered by the form test.

### 7. Code that reads zod's internals

zod 4 has no `ZodEffects`. A refined object stays a `ZodObject`, while transforms and
`z.preprocess` become `ZodPipe` with `in`/`out`. `_def.typeName` (`'ZodString'`) becomes
`_def.type` (`'string'`), `ZodDefault`'s `defaultValue` is a value instead of a function, an
enum's `_def.values` array becomes `_def.entries`, and `.describe()` is lost when a later
`.optional()` wraps the schema. Code that reads these doesn't throw. It quietly degrades to
"any" or "text".

| Where | What it does | Effect on zod 4 if left alone |
|---|---|---|
| `apps/core/src/engine/WorkflowAuthoring.ts` (`unwrap`, `defaultOf`, `isNumberOrTemplate`, `describeType`, `objectShape`) | Describes each action's params to the Assistant (`describe_actions`, drafts) | Every field described as `any`; no defaults; math fields lose "number" |
| `apps/desktop/src/components/ui/auto-form/` (`utils.ts`, `constant.ts` `DEFAULT_ZOD_HANDLERS`, `AutoForm.vue`, `AutoFormField.vue`, `AutoFormFieldObject.vue`, `AutoFormFieldArray.vue`, `AutoFormFieldRecord.vue`) | Picks the input for each step field, its options, default and required marker | Fields with no matching component; preprocess fields (math, string, `headless`) not unwrapped; options and defaults missing |
| `apps/desktop/src/utils/actionSummary.ts:122` | Field order for canvas summaries | Falls back to no order |
| `apps/desktop/src/components/task/TaskDialogActionEdit.vue:566` | `instanceof z.ZodObject` on runtime schemas | Works |
| `packages/schemas/src/createValidation.ts:92` | `instanceof z.ZodEffects` for `withDefaults` | Throws a `TypeError` for non-object schemas (`z.ZodEffects` is undefined); refined objects pass the first check |
| `packages/schemas/src/templateValidation.ts:29` | `instanceof z.ZodString` | Works (see section 2) |

**What changes:** one small module, `packages/schemas/src/schemaInfo.ts`, built only on zod
4's public API (`def.type`, `.unwrap()`, `.options`, `.shape`, `.element`, `.in`/`.out`,
`instanceof`). It answers what these places ask: the base type, the enum values, the
default, whether a field is optional, and the object shape. Core and Desktop call it instead
of reading `_def`, so the next zod change is one file. AutoForm's handler table is keyed by
the new type names.

### 8. Smaller API changes

| Change | Count | Where | What to do |
|---|---|---|---|
| `z.ZodIssueCode.custom` | 13 in 8 files | `buildPluginSchema.ts`, `condition.ts`, `Variable.ts`, `cryptography.ts`, 4 Desktop forms | Still exists (deprecated); switch to `code: 'custom'` while there |
| `.superRefine` / `.refine` | 10 / 28 | schemas, Desktop forms | No change needed: none use `ctx.path` or a function as the second argument; checked that refinements run alongside field errors exactly as in zod 3 |
| `.transform` / `z.preprocess` / `.pipe` | 5 / 8 / 1 | `Tag.ts`, `Task.ts`, `datetime.ts`, `math.ts`, `string.ts`, `array.ts`, `object.ts`, `email.ts`, `browser.ts`, `createValidation.ts` | Behaviour same (`tag.label.required` still from the pipe); only the introspection in section 7 cares |
| `.nonempty()` | 4 | `math.ts`, `pdf.ts` | Same check; inferred type becomes `T[]` instead of `[T, ...T[]]`. Fix any type error it causes |
| `.passthrough()` / `.strict()` | 4 / 75 | `browser.ts`, `database.ts`, `ssh.ts` / `App.ts`, `cache.ts` | Deprecated, kept by zod ("will not be removed"). Leave as they are |
| `message:` param | ~70 in schemas | everywhere | Deprecated alias of `error`, still works. Leave |
| `ZodTypeAny`, `AnyZodObject`, `ZodType<T, any, any>`, `z.ZodEffects` as types | 58 in 20 files | `createValidation.ts` (9), `WorkflowAuthoring.ts` (9), `buildPluginSchema.ts` (5), … | `z.ZodType`; `ZodType` loses its third generic |
| `z.coerce.*` | 42 in 6 files | `browser.ts` 23, `math.ts` 9, … | Input type becomes `unknown`; runtime same |
| `z.custom(..., { message })` | 7 | `packages/types` | Works unchanged (checked) |
| `.errors` on `ZodError`, `.format()`, `.flatten()`, `instanceof ZodError`, `z.nativeEnum`, `.merge`, `.deepPartial`, `z.function`, `z.promise`, `.brand`, `.ip()` | 0 | — | Nothing to do. Code already reads `.issues`, and `ActionError` duck-types it |
| `z.infer` | 388 | everywhere | Types only; compile errors guide any fix (mostly from `.default` and `.nonempty`) |

`ZodError.message` is still the JSON array of issues on zod 4, which `ActionFactory.ts:84`
and `readableValidationError` depend on (checked). The issue objects change shape
(`unionErrors` becomes `errors`, and `received` is gone from most `invalid_type` issues).
Nothing reads those fields; `readableValidationError` uses only `path` and `message`.

### 9. Desktop forms: drop `@vee-validate/zod`

vee-validate 4.15.1 is the latest stable release, and it doesn't understand Standard Schema
(`~standard` appears nowhere in its build). 5.0.0 is still beta (`5.0.0-beta.1`, March 2026).
`@vee-validate/zod`'s latest release is also 4.15.1, still peering on `zod ^3.24.0`, and it
reads zod 3 internals (`unionErrors`, `_def.defaultValue()`, `ZodFirstPartyTypeKind`).

**What changes:** a local `apps/desktop/src/utils/zodTypedSchema.ts`, about 60 lines, that
implements vee-validate's `TypedSchema` interface (`parse` → `{ value, errors: [{ path,
errors }] }`, plus `cast` for initial values) on zod 4. It does what the package did: it
flattens union issues into their paths, and it fills in defaults from the object shape
through `schemaInfo.ts`. The 15 files importing `toTypedSchema` change only their import.
Then `@vee-validate/zod` is removed from `apps/desktop/package.json`, and the `overrides`
block is removed from the root `package.json`. When vee-validate 5 is stable, it can take
zod 4 schemas directly and the adapter goes away.

### 10. Core's MCP server and the Assistant

- `@modelcontextprotocol/sdk` 1.32.2 accepts `zod ^3.25 || ^4.0`. It detects a zod 4 schema
  by `_zod` and converts it with zod's own `toJSONSchema` (target draft-7, input side). zod 3
  schemas go through `zod-to-json-schema`. Core's shapes in `McpServer.ts` all switch
  together, so they never mix.
- `packages/agent` doesn't use zod. Its own tools are hand-written JSON Schema
  (`AgentLoop.ts`, `DraftLoop.ts`), and Core's tools reach it as JSON through MCP.
  `zod-to-json-schema` isn't imported anywhere in our code; it stays installed only as an SDK
  dependency. `@anthropic-ai/sdk` and `openai` have optional zod peers that accept 4.
- **What the Assistant sees changes slightly.** Checked on the `exec_task` and
  `search_workflows` shapes: zod 4 drops the top-level `"additionalProperties": false` and
  adds `"propertyNames": { "type": "string" }` to records. Descriptions, `required`, and
  min/max are the same. The providers pass the schema through untouched. Anthropic and
  OpenAI accept both. Gemini's `parametersJsonSchema` supports a subset of JSON Schema, so
  it needs a live check (see Risks).
- The `as any` casts around `server.registerTool` (`McpServer.ts:292`, TS2589 against zod
  3.25's types) may no longer be needed. Try removing them.

## Where error text reaches people

With sections 1–3 in place, all of these keep today's text. The snapshot tests below prove
it, and they are the list of places to look at if a test shows a difference.

| Where | Path through the code | What people see |
|---|---|---|
| Step check before a run (built-in and plugin) | `ActionFactory.ts:84` → `readableValidationError` | Run log, Desktop run page, CLI, MCP `exec_task` reply: `group.name: path: message; …` |
| Step check while running | `Action.ts:120` → `ActionError.fromCaught` | Desktop run page and CLI box (`path → message`); run log `message (path); …` |
| Saving or checking a workflow | `TaskValidation.ts` (issue messages joined; `readableValidationError` per step) | Desktop editor and import (`useErrorT` translates keys), CLI, `tipeline workflow check` |
| Assistant drafts and `check_workflow` | `WorkflowAuthoring.ts:404`, `readableFormatErrors` (keys → sentences) | Assistant replies, draft errors in Desktop and CLI |
| Hub plugin update review | `PluginUpdateCheck.ts:134` (`invalid_settings`) | Desktop update review, `tipeline hub updates` |
| App source | `formatAppSourceIssues` (`App.ts:1847`), `Core.ts:785` | App builder problems, app import |
| Project map | `ProjectMapService.ts:385` (first issue) | Project map save error |
| Desktop forms | vee-validate → `FormMessage.vue` (translates keys via `validation.json`) | Field errors in every form, Spanish included |
| Desktop code editor | `useTaskSource.ts:91` | Workflow YAML panel |
| Desktop canvas badges | `flowValidation.ts` (`success` only) | Red badge on invalid steps: no text, but acceptance matters |
| Catalog | `scripts/check.mjs` lines 226, 322, 380 | `path: message` per plugin docs example, workflow step and workflow |

If sections 1–3 were skipped, Spanish users would see English zod text in forms. Only i18n
keys are translated, and `validation.json` has 77 keys and none of zod's own sentences.

## Order of work

On a branch off `dev` (e.g. `chore/zod-4`), after the tests in "Before migrating" are merged.
Sizes are rough working time.

1. **Baseline** (½ day). Run `npm test` on `dev` and record which tests already fail. Save
   the catalog's `npm run check -- --strict` and `npm test` output, plus the snapshot files
   from the next section.
2. **Dependencies** (¼ day). zod `^4.6.7` in `packages/types`, `packages/utils`,
   `packages/schemas`, `apps/core` and `apps/desktop`. Remove `@vee-validate/zod` and the
   root `overrides` entry. `npm install`, then `npm ls zod` must show one copy, 4.6.7, shared
   with `chromium-bidi`, the MCP SDK and the AI SDKs.
3. **`packages/types`** (¼ day). `z.custom` unchanged; type-check only.
4. **`packages/utils`** (½ day). `projectMap.ts`: two one-argument records; `utils` tests.
5. **`packages/schemas`** (2½–3 days, the bulk). `zodMessages.ts` (section 1),
   `orTemplateString` union error (2), `required_error`/`invalid_type_error` (3), records and
   `partialRecord` (4), `.optional()` on bare `any`/`unknown` keys (5), `buildPluginSchema`
   defaults (6), `schemaInfo.ts` and `createValidation.ts` (7), type changes (8). Gate: the
   schemas snapshot tests are unchanged.
6. **`apps/core`** (1 day). `WorkflowAuthoring.ts` onto `schemaInfo.ts`; `McpServer.ts`
   record and casts; types in `PluginLoader.ts`, `PluginSchemaRegistry.ts`,
   `TaskValidation.ts`. Gate: core tests at the baseline, `describe_actions` snapshot
   unchanged, MCP `tools/list` snapshot changed only as in section 10.
7. **`apps/desktop`** (2 days). `zodTypedSchema.ts` and the 15 imports (9); AutoForm onto
   `schemaInfo.ts` (7); `NewTaskForm.vue`, `VariableBooleanForm.vue`, `ZodIssueCode`. Gate:
   Desktop tests, the AutoForm shape snapshot, `vue-tsc`, and a pass through the step editor
   with one action from each group and a plugin action.
8. **Catalog and packaging** (½ day). Build types, utils and schemas, then run the catalog
   checks against this working tree (see Tests). Rebuild Desktop's bundled Core
   (`apps/desktop/scripts/stage-core.mjs` copies from the root `node_modules`) and check that
   `resources/core/node_modules/zod` is 4.6.7 and the only copy.
9. **Docs and release notes** (¼ day). Mention the npm packages (below) and any deliberate
   change that survives review.

Total: about 7–9 working days.

**npm packages:** `@tipeline/schemas`, `@tipeline/types` and `@tipeline/utils` are published
(0.4.0, with `zod ^3.25.76`). Their exported schemas become zod 4 schemas, which a zod 3
consumer can't compose with. Ship them as 0.5.0, the breaking-change bump for 0.x, and say so
in the release notes.

## Tests

### What covers each part today

| Part | Existing tests |
|---|---|
| `buildPluginSchema` | None directly. Indirectly: `apps/core/tests/hub/PluginUpdateCheck.test.ts`, `apps/desktop/tests/flowFieldErrorActions.test.ts` |
| Built-in action schemas | The core action suites (`apps/core/tests/action/actions/`, ~984 tests) run actions through their runtime schemas; `actionExamples.test.ts` parses every action's examples |
| Error text | `apps/core/tests/utils/readableError.test.ts`, `ActionError.test.ts`, `validation/AppSource.test.ts`, `apps/desktop/tests/AutoFormArrayDialog.test.ts`: the only 4 files asserting any zod wording |
| Assistant descriptions | `apps/core/tests/engine/WorkflowAuthoring.test.ts` (some actions, not all) |
| MCP | `apps/core/tests/engine/McpServerInProcess.test.ts` |
| Forms, AutoForm internals, `orTemplateString`, `createValidation`, `condition.ts`, `Tag.ts`, `Form.ts` | None |

`packages/schemas` has no tests at all (its `test` script is `echo "No tests yet"`), and the
repo has no snapshot tests. Most message changes would pass unnoticed today.

### Before migrating: snapshots written against zod 3

These go in first, in their own PR on `dev`, and must pass on zod 3. On the migration branch
they must pass unchanged. Any snapshot update is a decision recorded in this file. vitest is
already in the workspace (`packages/utils` uses it), so `packages/schemas` only needs a
`test` script.

1. **`packages/schemas/tests/buildPluginSchema.test.ts`.** A table of declarations × inputs,
   each snapshotting `{ success, data, issues: [path, message] }`. It covers every type
   (`string` with `enum`/`min`/`max`/`pattern`, `number` with `min`/`max`/`precision`,
   `boolean`, `date`, `html`, `variable`), `required`, `default` (including `"5"` on a
   number), and rules. Inputs include: valid literals; `"{{ a.b.c }}"` and `"{= a.b =}"` in
   every typed field; embedded templates (`"X{{ y }}"`) in string fields and in number
   fields; wrong types; `null`; missing required fields, including a required `variable`;
   unknown keys; a rule firing alongside a field error. Also every declaration in the
   catalog's plugins, parsed against its documented examples.
2. **`packages/schemas/tests/actionSchemas.test.ts`.** For every built-in action: its creation
   schema against `{}` (missing-field messages and bare `any` keys); every example from
   `actionExamples.generated.ts`; one wrong-type value per field; and the runtime schema's
   output for `{}` and for the examples (locks defaults).
3. **`packages/schemas/tests/documents.test.ts`.** Task, App, Project, Hub, Tag, Var, Variable,
   Form and condition schemas: missing and wrong-type fields (the i18n keys), `strict()`
   extra keys, app `events` with only some keys, tag normalising.
4. **`apps/core/tests/engine/describeActions.snapshot.test.ts`.** `describeType`, defaults and
   field lists for every built-in action, i.e. exactly what the Assistant is told.
5. **`apps/desktop/tests/autoFormShapes.test.ts`.** For every built-in action: the component
   AutoForm picks for each field, its options, default and required marker, computed through
   the same `utils.ts` functions.
6. **`apps/desktop/tests/typedSchema.test.ts`.** A form with i18n-key messages (`NewTaskForm`'s
   and `projectCreationSchema`) reports the keys per path; a union field reports per path;
   initial values include defaults. It runs against `@vee-validate/zod` first and against the
   local adapter after.
7. **MCP `tools/list`.** Extend `McpServerInProcess.test.ts` to snapshot every tool's
   `inputSchema`. This one is expected to change (section 10); review the diff line by line.

### During and after

- Each package's tests at its step in "Order of work", then the full `npm test` against the
  baseline from step 1.
- **Catalog**, against the migrated schemas. Run `npm run build --workspace=packages/types
  --workspace=packages/utils --workspace=packages/schemas` in this repo. Then, in
  `../tipeline-catalog`, run `npm test` and `npm run check -- --strict` (`TIPELINE_REPO`
  defaults to `../tipeline`, which is this working folder). Diff the output with the
  baseline from step 1. It must be identical, apart from timings.
- **Catalog CI** checks out tipeline's `main` (`.github/workflows/ci.yml`). It stays on zod 3
  schemas until the migration reaches `main` in a release, and needs no change. Run the
  local check again on the release PR before merging to `main`.
- **By hand in Desktop:** create and edit a step from each action group and one plugin action;
  check that the fields, defaults and required markers match `dev`. Submit the New Workflow,
  Variable, Project, Tag, Schedule and App forms empty and with wrong values, in English and
  Spanish. Run a workflow with a bad param and read the run page. Ask the Assistant for a
  draft with each provider that has a key.

## Risks

| Risk | How it's caught | Size if it happens |
|---|---|---|
| A message changes that people or scripts rely on (hub plugin errors, catalog output, Spanish forms) | Snapshots 1–3 and 6, catalog output diff | Small: extend `zodMessages.ts` or the union rule |
| Something accepted today is rejected (or the reverse): union choice, `any` keys, records, URL/email rules | Snapshots 1–3, the core action suites, catalog `check` | Small per case; the decision belongs in this file |
| AutoForm shows a wrong or missing input for some field type (preprocess, pipes, records, arrays of enums) | Snapshot 5 and the by-hand pass | Medium: the AutoForm files are the least tested code here |
| The Assistant gets worse descriptions (`any` everywhere) without anything failing | Snapshot 4 | Small |
| Gemini (or another provider) rejects `propertyNames` or the missing `additionalProperties` | A live draft per provider; snapshot 7 | Small: strip or add the keys in `McpClient` before handing tools to providers |
| The global `z.config` map changes messages elsewhere in the process (MCP SDK argument errors, `chromium-bidi`) | Read MCP argument errors in `McpServerInProcess.test.ts` | Low impact: zod 3 wording there is fine |
| A second zod copy sneaks back (a dependency pinned to zod 3) | `npm ls zod` in CI or the release checklist; the MCP SDK's "Mixed Zod versions" error | Small |
| External users of `@tipeline/schemas` on npm break | Release notes and the 0.5.0 bump | Not ours to fix; documented |
| Desktop's bundled Core ships a stale zod 3 | Check `resources/core/node_modules` after `stage-core` | Small |

## `npm audit` afterwards

Today (2026-12-10): 36 entries, 4 high and 32 moderate.

| Entry | Severity | Afterwards |
|---|---|---|
| `zod` (GHSA-mrhx-c7xc-m3w5, `<4.6.6`) | high | **Gone**: 4.6.7 |
| `@vee-validate/zod` (via `zod`) | high | **Gone**: package removed |
| `tar` (inside build tools) | high | Stays; separate fix (`fixAvailable: true`) |
| `vite` (inside `vitepress`, docs site) | high | Stays; waits on vitepress |
| 32 moderate (electron-builder chain, minimatch/glob, cheerio/css-what, node-ipc, archiver, puppeteer-extra, ts-morph, vue-tsc, `@vue/test-utils`, esbuild, vitepress) | moderate | Stay; unrelated to zod |

Expected: 34 entries, 2 high and 32 moderate. That alone doesn't get the Scorecard check
below 10; `tar` and the moderate chains are the next work for that.

## Not verified

- How the Scorecard's Vulnerabilities check counts these (it reads OSV advisories, not npm
  audit entries), so the exact score afterwards is unknown.
- Whether the advisory's fix also covers code reached through the `zod/v3` subpath of zod 4.
  This plan doesn't use it.
- Gemini's acceptance of zod 4's tool schemas; this needs a live run with a key.
- The prototype in sections 1–2 covered 15 message cases and the plugin cases listed. The
  full list comes from snapshots 1–3 on the real schemas.
- The AutoForm and Desktop form behaviour on zod 4; nothing in Desktop was run.
- The test baseline on `dev` today; the suites weren't run for this plan.

## What was done

The snapshot tests went in first and were recorded on zod 3. Then zod was switched and the
code changed until they passed unchanged, except for the two deliberate changes listed below.

**Tests added** (all recorded on zod 3):

| File | What it locks |
|---|---|
| `packages/schemas/tests/buildPluginSchema.test.ts` | 33 plugin inputs plus required, default and rule cases: accepted values, output and every message |
| `packages/schemas/tests/documents.test.ts` | Workflow, step, variable, project, tag, hub, form, condition and app schemas: missing fields, wrong types, i18n keys |
| `apps/core/tests/validation/actionSchemaSnapshots.test.ts` | Every built-in action (360): creation and runtime schemas on `{}`, on its docs example, and with each field left out or given a wrong value; what `describe_actions` tells the Assistant |
| `apps/core/tests/engine/McpServerInProcess.test.ts` | The JSON Schema of every MCP tool |
| `apps/desktop/tests/autoFormShapes.test.ts` | For every action, the input AutoForm picks for each field, its choices, default and required marker |
| `apps/desktop/tests/zodTypedSchema.test.ts` | Desktop form errors (i18n keys by field), union errors, starting values |

`packages/schemas` now runs vitest (`npm -w packages/schemas test`).

**Beyond the plan.** The snapshots and a scan of every action schema found these, all fixed
to behave as on zod 3:

- **Defaults:** every `.default()` in `packages/schemas` is now `.prefault()`, zod 4's name for
  zod 3's behaviour (the default is checked like a value). One case mattered: an app history
  filter's `{}` default would have come back without its `mode`.
- **Hub updates:** `hubUpdateSchema` is `hubSchema.partial()`, and zod 4 applies defaults inside
  it, so renaming a hub would have turned automatic updates back on. It now declares
  `autoUpdate` without a default.
- **Refined strings and templates:** a `z.string().refine(...)` is still a ZodString in zod 4,
  so `orTemplateString` would have let a date field take `"on {{ d }}"`. It now gives refined
  strings the exact-template rule, as before.
- **Union errors:** besides the error map, the template options' refinements abort, so zod 4's
  own rule returns all of the field's issues when only the field got past its type, as zod 3
  did ("too short" and "fails pattern" together).
- **Keys that coerce a missing value:** `browser.emulateDevice`'s `device` and the screenshot
  options' `path` and `fullPage` could be left out on zod 3 (coerced to `"undefined"` and
  `false`); zod 4 requires them. `coercedWhenMissing()` keeps the old rule. A scan of every
  action schema for keys that accept `undefined` but that zod 4 would require now finds none.
- **Cross-field checks:** zod 4 skips an object's refinements after more kinds of issue than
  zod 3 (a record key failing its own refinement), so an app with an unknown table event
  reported only that. `zod3Refinement` (a `when` rule) is on the object-level refinements in
  `App.ts`, `Variable.ts`, `condition.ts`, `cryptography.ts` and `buildPluginSchema`.
- **App events:** zod 4's `partialRecord` reports an unknown event as an unrecognized key. The
  key is a string piped into the enum instead, which keeps the record partial and the message.
- **Desktop reactivity:** a zod 4 schema can't sit inside Vue's deep reactive proxy (`_zod` is
  read-only and non-configurable, so reading it through the proxy throws). The step editor
  broke on opening, which the existing `autoFormNumberTemplate` tests caught. Its schema is a
  `shallowRef` now, and the plugin store's cache uses `markRaw`.
- **Docs generator:** `apps/docs/scripts/generate-actions.ts` read zod internals too (it wasn't
  in the inventory, which only searched `src` folders). It now uses `schemaInfo`.
  Regenerating the action reference changes only the element `attribute` param (below).

**Helpers added to `@tipeline/schemas`:** `zodMessages.ts` (zod 3's messages,
`fieldMessages`, `zod3Refinement`), `anyValue.ts` (`anyValue`, `unknownValue`,
`coercedWhenMissing`, `isShownAsRequired`) and `schemaInfo.ts`. Core's `WorkflowAuthoring.ts`,
Desktop's AutoForm, `actionSummary.ts` and the docs generator read schemas only through
`schemaInfo.ts`. Desktop's forms use `apps/desktop/src/utils/zodTypedSchema.ts`.

**Deliberate changes** (snapshots updated or documented):

- MCP tool schemas: no top-level `"additionalProperties": false`, and `"propertyNames"` on
  records (section 10). Making the tool inputs strict would bring the first back, but would
  start rejecting extra arguments that are stripped today.
- The docs' action reference shows the element `attribute` param (`browser.getElementAttribute`
  and three others) as optional with default `"text"`. That has always been its behaviour; on
  zod 3 the generator couldn't see the default through the `.refine()`.
- `VariableBooleanForm`'s value now defaults to `false` (section 6).

**Checked:**

- Tests compared with the zod 3 baseline. Core 3114/3114 (2751 before plus the new
  snapshots), Desktop 1522/1522 (1159), utils 312, agent 92, CLI 73, client 32, server 133
  (one test failed in the baseline run and passed after), schemas 14.
- `vue-tsc` on Desktop. Builds of Core, CLI, server and the shared packages, and Desktop's
  `stage:core` and `vite build` (`electron-builder` not run). The bundled Core has one zod,
  4.6.7.
- tipeline-catalog against this tree: `npm run check -- --strict` output identical to before
  (23 plugins, 45 workflows/apps/examples, 0 errors, 0 warnings), `npm test` 293/293.
- `npm audit`: 34 entries (2 high: `tar`, `vite`), as expected above.
- `package-lock.json` changes only zod (3.25.76 → 4.6.7, one copy) and removes
  `@vee-validate/zod`.

**Still to do:** a pass through Desktop by hand (step editor for each action group and a
plugin action, the forms in English and Spanish, a run with a bad param); an Assistant draft
with each provider, Gemini especially; the 0.5.0 version bump and release notes when this ships.
