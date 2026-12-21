---
title: Getting Started
description: Install Semola, then pick a module to start with
---

## Install

```sh
bun add semola
```

npm, pnpm and yarn work too. Import only the modules you use, such as `semola/api` or `semola/queue`.

## Next steps

The website's [Get started](https://semo.la/docs/getting-started) page has four runnable starting points: an HTTP route, a background job, a durable workflow and a database query. Their code is in [`apps/docs/examples/start`](../apps/docs/examples/start) and CI runs it against the published `semola` release the site pins.

Then read the page for each module you use, starting from the [introduction](./index.md).
