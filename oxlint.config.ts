import { defineConfig } from "oxlint";

export default defineConfig({
  ignorePatterns: [
    "archive/**",
    "node_modules/**",
    // Vendored third party, upstream owns the style.
    "tools/oxlint/anti-slop/**",
    // Written by Claude Code, regenerated at each update (scripts/headless/claude-code-types.ts).
    "vellum/types/**",
    // Vendored from the claude-api skill's eval runner scaffold, upstream owns the style.
    "goalify/evals/run-eval.mjs",
  ],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "local", specifier: "./tools/oxlint/local/index.ts" },
  ],
  options: { typeAware: true },
  categories: {
    correctness: "error",
    suspicious: "error",
    pedantic: "error",
  },
  rules: {
    // Every parameter typed `Readonly<…>` down to its nested arrays and maps: thousands of
    // signatures rewritten for a mutation the immutable style here already avoids.
    "typescript/prefer-readonly-parameter-types": "off",

    // Their fixer is rated safe, so the post-edit hook applies it at every edit, and it breaks code
    // here: it drops `void` from a forced reflow (`void el.offsetWidth`), the `never` members of a
    // compile-time exhaustiveness union, and an `expect<unknown>` that lets a test pass unbranded
    // data to a branded parser.
    "typescript/no-meaningless-void-operator": "off",
    "typescript/no-redundant-type-constituents": "off",
    "typescript/no-unnecessary-type-arguments": "off",

    // @types/bun types `expect(…).rejects.toThrow()` as `void`, so the rule reads every awaited
    // rejection assertion as an `await` of nothing, and its fix leaves that assertion unawaited.
    "typescript/await-thenable": "off",

    // A type parameter named once correlates a key with its value (`PARAMS[key].read` in
    // atlas's navigation.ts), and where it stands for a caller's own type, anti-slop's
    // no-unknown-parameters and no-unknown-returns refuse the `unknown` the rule would put there.
    "typescript/no-unnecessary-type-parameters": "off",

    // A `default` here is the answer to every member the switch does not name, on purpose.
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],

    // A branded type is minted by its parser with an `as`, each under the SAFETY comment
    // anti-slop's require-safety-comment-for-type-assertion asks: the rule refuses every one.
    "typescript/no-unsafe-type-assertion": "off",

    // tsgo's noImplicitReturns holds a function to one return on every path; this rule also
    // refuses a switch exhaustive over a union with no return after it, and an effect whose
    // cleanup is the only value it returns.
    "typescript/consistent-return": "off",

    // A branded string (`WipDir`, `ProjectPath`) is a string intersected with a brand, which the
    // rule reads as an object in a template.
    "typescript/restrict-template-expressions": "off",

    // An optional text or flag reads as absent when empty or false, on purpose; a nullable number,
    // an object, `any` and a union of these still have to be compared.
    "typescript/strict-boolean-expressions": [
      "error",
      { allowNullableBoolean: true, allowNullableString: true },
    ],

    // An async function awaits the promise it returns, so a rejection names it in the stack and
    // a `try` around the return catches it.
    "typescript/return-await": ["error", "always"],

    // A promise handed to a `void` callback is no-misused-promises', and a value dropped by an
    // array method is array-callback-return's; what is left, a `push` or a `delete` answered into
    // a callback that ignores it, costs this rule about 14 s of each whole-repository lint.
    "typescript/strict-void-return": "off",

    // Size metrics demand a structural rewrite of the script layer, which is
    // out of scope here. Re-enable them behind a dedicated refactor.
    "max-lines": "off",
    "max-lines-per-function": "off",
    "max-depth": "off",

    // The ASCII-diagram fixtures annotate each array line with the column the
    // line is testing. Moving those notes off the line loses that pairing.
    "no-inline-comments": "off",

    // A required `string | undefined` parameter needs an explicit `undefined`
    // argument. The rule reads the call site only, and its fix breaks the call.
    "unicorn/no-useless-undefined": ["error", { checkArguments: false }],

    // Its fix is not behaviour-preserving: parseInt("") is NaN but Number("")
    // is 0, which turns a rejected CLI argument into a valid zero. They also
    // disagree on "12abc" (12 vs NaN) and "0x10" (0 vs 16).
    "unicorn/prefer-number-coercion": "off",

    // The guards it flags (Number.isNaN on a parsed date, Array.isArray on parsed JSON,
    // instanceof on a DOM node) reject bad input data, not a call with a wrongly typed
    // argument, so a TypeError would misname them.
    "unicorn/prefer-type-error": "off",

    // Deferred work carries a TODO(#issue) marker in the source, as in
    // scripts/gates/lint-shell.ts. The rule would reject every one of them.
    "no-warning-comments": "off",

    // Option semantics are inverted here: `true` bans the directive, `false`
    // allows it unconditionally. Spelling the policy out keeps it alive if
    // `pedantic` is ever lowered, which would otherwise drop it with no diff.
    "typescript/ban-ts-comment": [
      "error",
      {
        "ts-check": false,
        "ts-expect-error": "allow-with-description",
        "ts-ignore": true,
        "ts-nocheck": true,
        minimumDescriptionLength: 3,
      },
    ],

    "anti-slop/no-array-filter-map": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reduce-accumulator-copy": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",

    "local/no-raw-git-spawn": "error",
    "local/no-raw-rename": "error",
    "local/no-raw-write": "error",

    // Off until the docs and comments it reports are rewritten.
    "local/no-frozen-facts": "off",
  },
  overrides: [
    {
      // bun:test and Playwright share Jest's `describe`, `test` and `expect`, which the plugin reads.
      files: ["**/*.test.ts", "**/*.spec.ts", "**/*.e2e.ts"],
      plugins: ["jest"],
      rules: { "jest/padding-around-all": "error" },
    },
    {
      // bun:test types its asymmetric matchers (`expect.any`, `expect.stringContaining`) as `any`,
      // and an expectation holds them or is one by design. It types `expect(…).rejects.toThrow()`
      // as `void`, which every awaited rejection assertion then reads as.
      files: ["**/*.test.ts", "**/*.spec.ts", "**/*.e2e.ts"],
      rules: {
        "typescript/no-confusing-void-expression": "off",
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-assignment": "off",
      },
    },
    {
      // The `claude-code` module these import is typed by `.claude-plugin/types/`, which Claude Code
      // writes when it loads the plugin and no clone holds: every value of it reads as `any` here,
      // under the mod's own tsconfig.json, which type-aware linting reads for its files. Where they
      // are there, a Button's `onPress` property returns the promise of `update($, …)`, the idiom
      // those types document: the engine settles the work an `onPress` leaves running, so a
      // property may return a promise where `void` is typed, and every other check of the rule holds.
      files: [
        "atlas/hooks/**/*.ts",
        "griller/hooks/**/*.ts",
        "pinpoint/hooks/**/*.ts",
        "secret-pane/hooks/**/*.ts",
        "todos/hooks/**/*.ts",
      ],
      rules: {
        "typescript/no-misused-promises": ["error", { checksVoidReturn: { properties: false } }],
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/strict-boolean-expressions": "off",
      },
    },
    {
      // A file of vellum holds one notion; past this size it holds two, and an agent reads the
      // whole of it to change one.
      files: ["vellum/src/**/*.ts", "vellum/src/**/*.tsx"],
      rules: { "max-lines": ["error", { max: 500 }] },
    },
    {
      // The page's components and the hooks its modules export (`usePage`, `useNotices`): a hook
      // after an early return or inside a branch is a crash in production the moment the count
      // changes, and neither tsgo nor the categories see it. The plugin's other rules the
      // categories would turn on are off: each would rewrite a handler the page keeps on purpose
      // (`onInput` on a controlled field, `onClick` on a radio).
      files: ["vellum/src/**/*.ts", "vellum/src/**/*.tsx"],
      plugins: ["react"],
      rules: {
        "react/rules-of-hooks": "error",
        "react/react-in-jsx-scope": "off",
        "react/exhaustive-deps": "off",
        "react/exhaustive-effect-dependencies": "off",
        "react/memo-dependencies": "off",
        "react/set-state-in-effect": "off",
        "react/immutability": "off",
        "react/refs": "off",
        "react/checked-requires-onchange-or-readonly": "off",
        "react/no-unescaped-entities": "off",
        "react/no-unstable-nested-components": "off",
      },
    },
    {
      // A suite grows with the behaviours it holds, one per test: its size says nothing of its notions.
      files: ["vellum/src/**/*.spec.ts", "vellum/src/**/*.test.ts", "vellum/src/**/fixtures/**"],
      rules: { "max-lines": "off" },
    },
    {
      // Over the size today, each a cut still to make:
      // - runtime/page/state.ts: the page's one store; the review's actions and the documents' and
      //   the shell's read each other both ways (loadReview settles the edit, decide loads again).
      // - runtime/server/queue.ts: the queue, the step, the channel, the draft and the view in one class.
      // - runtime/hooks/register.ts: every hook sits where `$` is spelled, which the engine requires
      //   of one file; what reads no `$` can leave it.
      // - steps/grill/page.tsx: the grill's renderer, band and panel in one half.
      // - formats/markdown/page.tsx: the renderer and the states of its sheet.
      // - formats/html/frame.ts: the script the mockup's frame runs, built by its path.
      files: [
        "vellum/src/runtime/page/state.ts",
        "vellum/src/runtime/server/queue.ts",
        "vellum/src/runtime/hooks/register.ts",
        "vellum/src/steps/grill/page.tsx",
        "vellum/src/formats/markdown/page.tsx",
        "vellum/src/formats/html/frame.ts",
      ],
      rules: { "max-lines": "off" },
    },
    {
      // The source of every copy carries the lowest ceiling a copy answers to, vellum/src/'s: a
      // module past it would fail the lint on a copy, which nobody edits.
      files: ["tools/platform/*.ts"],
      rules: { "max-lines": ["error", { max: 500 }] },
    },
    {
      // A suite grows with the behaviours it holds, one per test: its size says nothing of its notions.
      files: ["tools/platform/*.test.ts"],
      rules: { "max-lines": "off" },
    },
    {
      // A file of agent-hooks holds one notion; past this size it holds two.
      files: ["agent-hooks/**/*.ts"],
      rules: { "max-lines": ["error", { max: 600 }] },
    },
    {
      // A suite grows with the behaviours it holds, one per test: its size says nothing of its notions.
      files: ["agent-hooks/**/*.test.ts"],
      rules: { "max-lines": "off" },
    },
  ],
});
