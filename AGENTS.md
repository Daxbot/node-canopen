# AGENTS.md

This file gives the rules for AI coding agents that work in this repository.
CONTRIBUTING.md gives the rules for all contributors.

## Attribution

If you write a commit, end the commit message with an attribution line. The
line names the tool or model that did the work. You can use any common
trailer style.

For example, either of these lines is correct:

```
Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
Assisted-by: Claude:claude-fable-5-2
```

A commit has only one attribution line. If you amend a commit that has an
attribution line, keep that line and do not add your own. If you amend a
commit that has no attribution line, add your own.

If you rewrite a commit, use the attribution line of the model that made
most of the changes. A rewrite replaces most of the original changes.

Do not commit AI-assisted work to the `6.x` branch. That branch stays
human written.

## Order of authority

When you select a name or a behavior for the library, use the first source
in this list that gives a rule:

1. The CiA standards, such as CiA 301, CiA 305 and CiA 306.
2. [CANopenNode](https://github.com/CANopenNode/CANopenNode), the C implementation of CANopen.
3. [python-canopen](https://github.com/canopen-python/canopen), the Python implementation of CANopen.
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

## Scope

The library does the services that the CiA standards define. Do not add a
behavior on the bus that no CiA standard defines.

The library allows helper methods that no standard defines, such as
`device.mapRemoteNode()`. A helper makes the CiA services easier to set up
or to use. It does not add a behavior on the bus.

The source stays JavaScript with JSDoc comments. `tsc` makes the
declarations from those comments. Do not convert a file to TypeScript, and
do not write a `.d.ts` file by hand.

## Layout

- `index.js` is the complete public API. A user can reach only the items
  that this file exports.
- `source/device.js` has the Device class. Device makes one instance of
  each protocol module and connects the modules to each other.
- `source/od.js` has ObjectDictionary. `source/data_object.js` has
  DataObject.
- `source/eds.js`, `source/pdo_parameter.js` and `source/sdo_parameter.js`
  have the functions that ObjectDictionary uses to read and write its
  entries.
- `source/cmt.js` and `source/remote_node.js` have the helpers of Device
  for remote nodes.
- `source/protocol` has one file for each CiA service. Each service is a
  subclass of Protocol, from `source/protocol/protocol.js`. A service that
  has two sides has one file for each side and one file for the classes
  that the two sides share, for example `lss_master.js`, `lss_slave.js` and
  `lss.js`.
- `source/protocol/constants` has one file for each CiA service, with the
  enums and the other constants of the service, for example `NmtState` in
  `constants/nmt.js`. These files have no classes and require no other
  file.
- `source/functions` has pure functions that convert data.
- `source/errors.js` has `codedError()` and `codedWarning()`.
- `test` has the same layout as `source`. `test/types` makes sure that the
  declarations compile. `test/examples` runs the files in `examples`.

The `canopen-eds` and `canopen-xdd` packages read and write EDS and XDD
files. Do not parse those formats here.

The library has no CAN driver. Device emits a `message` event for each
frame that it sends, and takes each received frame through `receive()`.

## Where to put a change

- Name a new file with the short name that the CiA standard gives, in
  snake_case, for example `nmt.js` or `sdo_client.js`. The class can have
  the full name.
- A protocol module can require `od.js`, `data_object.js`, the parameter
  files, `errors.js`, `functions` and each file in `protocol/constants`.
  Put a new enum or constant that a different file uses in
  `protocol/constants`. It must not call a different module. If
  a behavior needs two modules, put it in Device.
- A part of a module, such as the heartbeat consumer of Nmt, does not hold
  the module. Give it only the data that it needs, and let it report with
  events. The module that owns the part listens, sends the frames and
  reports the faults.
- Keep each method in the body of its class. `tsc` leaves out a method that
  is attached from a different file.
- A new class, method or function is private unless the task asks for a
  public one. Give it a doc comment with `@private` and a `@since` tag.
- Write doc comments for classes, methods and functions, not for private
  fields. In a public class, put only `/** @private */` before a private
  field, because `tsc` shows a field without it as public. In a private
  class, a private field has no doc comment. If a field needs an
  explanation, use a `//` comment. Do not export it from
  `index.js` or from `source/protocol/index.js`.
- A private name starts with `_` if only its own class uses it. A private
  method that a different class of the library calls has no `_`, for
  example `emcy.errorReport()`, which Device calls.
- If you change the public API, also update `test/types/test_types.ts`. If
  the change breaks code that uses the library, add it to `MIGRATION.md`.
- To throw an error, use `codedError()` with a code that starts with
  `ERR_`. For a condition that is not fatal, emit a `warning` event.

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
npm run test:examples
npm run test:types
npm run jsdoc
```

The JSDoc comments in `source` make the TypeScript declarations and the HTML
documentation. If you change a doc comment, use only type syntax that both
`tsc` and `jsdoc` accept. `jsdoc` rejects these forms:

- An inline import, such as `import('./x').Y`. Use an `@import` comment.
- A tuple, such as `[number, string]`.
- An arrow function type, such as `(a: X) => void`. Use `function(X): void`.
- An optional member of a record, such as `{ a?: number }`.
- `typeof`, `keyof` and `&`.

Do not commit the `types` folder or the `docs` folder, because the tools
make them.

## Release process

A release moves the changes on `dev` to `main` and to npm. The version
changes only on the release branch, never on `dev`. Do these steps in this
order:

1. Merge the feature branches into `dev`.
2. Find the tag of the last release with
   `git describe --tags --abbrev=0 origin/main`. The tags have no `v`
   prefix, for example `8.0.1`.
3. Read the changes since that tag with `git log <tag>..dev` and
   `git diff <tag> dev -- MIGRATION.md`. Choose the level of the release:
   - major, if `MIGRATION.md` has a new section, such as
     `Version 8 to 9`. The release breaks code that uses the library.
   - minor, if the release adds a feature and breaks no code that uses
     the library.
   - patch, if the release has only bug fixes.
4. From `dev`, make a release branch with the name of the new version,
   for example `release/8.0.2`.
5. On the release branch, run `npm version major`, `npm version minor` or
   `npm version patch`, for the level from step 3. The command changes
   `package.json`, then makes a commit and a tag.
6. Push the release branch with its tag, and open a pull request to
   `main`. The pull request starts the checks.
7. If all of the checks pass, a maintainer merges the pull request into
   `main` with a merge commit. An agent does not do this step. The merge
   must not squash or rebase, because then the tag is not on `main`.
8. After the maintainer merges the pull request, merge `main` back into
   `dev`, and push `dev`. Then `dev` has the new version and the tag.
9. A maintainer publishes the release on npm from `main`. An agent does
   not do this step and does not run `npm publish`.
