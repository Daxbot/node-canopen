# AGENTS.md

This file gives the rules for AI coding agents that work in this repository.
CONTRIBUTING.md gives the rules for all contributors.

## Attribution

If you write or change a commit, end the commit message with an attribution
line. The line names the tool or model that did the work. You can use any
common trailer style.

For example, either of these lines is correct:

```
Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
Assisted-by: Claude:claude-fable-5-2
```

Do not remove an attribution line from a commit that has one. If you open a
pull request, say in the description that an AI tool helped write it.

Do not commit AI-assisted work to the `6.x` branch. That branch stays
human written.

## Order of authority

When you select a name or a behavior for the library, use the first source
in this list that gives a rule:

1. The CiA standards, such as CiA 301, CiA 305 and CiA 306.
2. CANopenNode, the C implementation of CANopen.
3. python-canopen, the Python implementation of CANopen.
4. Idiomatic Node.js.

A source lower in the list never overrides a source higher in the list. Some
names look unusual in JavaScript because a CiA standard defines them, for
example `addSdoClientParameter`, node-ID, LSS master and LSS slave. Keep
those names.

The order settles a conflict between sources. It does not tell you to read
all of them. You do not need a copy of the CiA standards, CANopenNode or
python-canopen, and you do not need to download them. Use the sources that
you already have.

The code in this repository already follows these sources. Match the names
and the behavior of the code near your change.

If you do not know what a higher source says, do not guess. Say in the pull
request which sources you used. The maintainer compares the change with the
other sources.

If the code refers to a standard, give the document and the clause in an
`@see` tag.

## How to write tests

Write few tests, and make each test find a real fault. A large number of
tests is not a goal. Before you add a test, name the fault in the library
that makes it fail. If you cannot name one, do not add the test.

Add a test in these cases:

- The change adds a behavior that a user of the library can see.
- The change fixes a bug. Write one test that fails without the fix.

Do not add a test in these cases:

- Another test already fails for the same fault.
- The test only shows that a value you set is the value you get.
- The test is for JavaScript or for a dependency, not for this library.
- The test only repeats the implementation, for example with a copy of a
  table from the source.

Some code changes are not visible to users. A test must stay correct after
such a change. Follow these rules:

- Use the public API and the frames on the bus. Do not read private fields.
- For an error, test the class and the `code` property. Do not compare the
  text of the message, because the text can change.
- Compare values, not formatted text. If the code writes text, parse the
  text and compare the result.
- Compare only the fields that the test is about, not a complete object.

Test that an event occurs, and do not wait for a fixed time:

- To wait for an event, use `waitFor()` from `test/helpers.js`.
- To wait until the bus is idle, use `settle()`.
- Do not use `sleep()` or `setTimeout()` to give the code time to finish.
- Do not test how long an operation takes.
- If the code uses a timer, set a short time in the object dictionary, then
  wait for the event.

A test that shows that nothing occurs needs a fixed time, so it is slow and
can fail by chance. Prefer a test that shows what does occur.

Make devices with `createDevice()` or `createBus()`, and call `stopAll()` in
`afterEach()`. Then no timer stays active after a test.

## Commands to run

Before you finish a change, run these commands and make sure that each one
passes:

```sh
npm test
npm run lint
```

Before you open a pull request, run these additional commands and make sure
that each one passes:

```sh
npm run test:types
npm run jsdoc
```

The JSDoc comments in `source` make the TypeScript declarations and the HTML
documentation. If you change a doc comment, use only type syntax that both
`tsc` and `jsdoc` accept. Do not commit the `types` folder or the `docs`
folder, because the tools make them.
