export const HERO_TEST_OUTPUT = `$ bun test api.test.ts
api.test.ts:
(pass) GET /users/:id answers 404 for an unknown id [2.45ms]
(pass) POST /users then GET /users/:id round-trips through the typed client [96.18ms]

 2 pass
 0 fail
 3 expect() calls
Ran 2 tests across 1 file. [156.00ms]`;
