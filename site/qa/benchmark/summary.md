### Home (`/` vs `/`)

| Metric | Old (Next.js) | New (Astro) | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile performance score | 94 | 100 | +6 pts |
| FCP (mobile) | 1.38 s | 1.02 s | 1.4× faster |
| LCP (mobile) | 3.03 s | 1.02 s | 3.0× faster |
| TBT (mobile) | 72 ms | 1 ms | −71 ms |
| CLS (mobile) | 0.000 | 0.000 | same |
| Speed Index (mobile) | 1.38 s | 1.02 s | 1.4× faster |
| Total byte weight (LH) | 628.0 KB | 140.6 KB | −78% (4.5× less) |
| JS transferred (LH) | 385.3 KB | 7.5 KB | −98% (51.1× less) |
| Requests (LH) | 35 | 7 | −80% (5.0× less) |
| Lighthouse desktop performance score | 100 | 100 | same |
| LCP (desktop) | 709 ms | 279 ms | 2.5× faster |
| TBT (desktop) | 0 ms | 0 ms | same |
| Script time to load, 4× CPU | 381 ms | 18 ms | 20.9× faster |
| Main-thread task time to load, 4× CPU | 1.95 s | 481 ms | 4.1× faster |
| Layout + style to load, 4× CPU | 984 ms | 211 ms | 4.7× faster |
| JS heap after load (after GC) | 6.3 MB | 1.1 MB | −82% (5.6× less) |
| Script time, scroll + hover, 4× CPU | 189 ms | 15 ms | 12.5× faster |
| Task time, scroll + hover, 4× CPU | 2.90 s | 1.03 s | 2.8× faster |
| Layout + style, scroll + hover, 4× CPU | 657 ms | 316 ms | 2.1× faster |
| Page height scrolled | 9,598 px | 7,697 px |  |
| Script time to load, unthrottled | 68 ms | 3.9 ms | 17.2× faster |
| Task time to load, unthrottled | 439 ms | 106 ms | 4.2× faster |
| Task time, scroll + hover, unthrottled | 901 ms | 303 ms | 3.0× faster |
| JS transferred (compressed) | 385.3 KB | 7.5 KB | −98% (51.1× less) |
| JS uncompressed | 1.17 MB | 12.9 KB | −99% (92.7× less) |
| CSS files transferred | 22.6 KB | 0.0 KB | −100% (none) |
| HTML transferred | 56.0 KB | 48.2 KB | −14% (1.2× less) |
| HTML uncompressed (new inlines its CSS) | 706.3 KB | 340.6 KB | −52% (2.1× less) |
| Fonts transferred | 67.0 KB | 81.7 KB | **+22% (more)** |
| Total transferred at load | 686.9 KB | 139.6 KB | −80% (4.9× less) |
| Requests at load | 37 | 7 | −81% (5.3× less) |
| Total transferred after full scroll | 837.5 KB | 139.6 KB | −83% (6.0× less) |
| TTFB median (50 sequential) | 18 ms | 3.9 ms | 4.7× faster |
| Throughput (32 concurrent, 10 s) | 50 req/s | 173 req/s | 3.5× more |

### Docs landing (`/docs` vs `/docs`)

| Metric | Old (Next.js) | New (Astro) | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile performance score | 100 | 100 | same |
| FCP (mobile) | 1.25 s | 760 ms | 1.6× faster |
| LCP (mobile) | 1.25 s | 760 ms | 1.6× faster |
| TBT (mobile) | 16 ms | 7 ms | −9 ms |
| CLS (mobile) | 0.000 | 0.000 | same |
| Speed Index (mobile) | 1.25 s | 760 ms | 1.6× faster |
| Total byte weight (LH) | 708.0 KB | 111.7 KB | −84% (6.3× less) |
| JS transferred (LH) | 385.3 KB | 4.9 KB | −99% (78.7× less) |
| Requests (LH) | 51 | 5 | −90% (10.2× less) |
| Lighthouse desktop performance score | 100 | 100 | same |
| LCP (desktop) | 363 ms | 232 ms | 1.6× faster |
| TBT (desktop) | 0 ms | 0 ms | same |
| Script time to load, 4× CPU | 346 ms | 18 ms | 18.8× faster |
| Main-thread task time to load, 4× CPU | 1.13 s | 319 ms | 3.5× faster |
| Layout + style to load, 4× CPU | 283 ms | 138 ms | 2.1× faster |
| JS heap after load (after GC) | 6.1 MB | 1.1 MB | −81% (5.4× less) |
| Script time, scroll + hover, 4× CPU | 52 ms | 5.2 ms | 10.0× faster |
| Task time, scroll + hover, 4× CPU | 346 ms | 135 ms | 2.6× faster |
| Layout + style, scroll + hover, 4× CPU | 98 ms | 18 ms | 5.3× faster |
| Page height scrolled | 1,920 px | 2,355 px |  |
| Script time to load, unthrottled | 63 ms | 3.9 ms | 16.2× faster |
| Task time to load, unthrottled | 241 ms | 57 ms | 4.2× faster |
| Task time, scroll + hover, unthrottled | 112 ms | 50 ms | 2.2× faster |
| JS transferred (compressed) | 385.3 KB | 4.9 KB | −99% (78.7× less) |
| JS uncompressed | 1.17 MB | 10.4 KB | −99% (114.4× less) |
| CSS files transferred | 22.6 KB | 0.0 KB | −100% (none) |
| HTML transferred | 15.2 KB | 22.0 KB | **+45% (more)** |
| HTML uncompressed (new inlines its CSS) | 77.4 KB | 105.4 KB | **+36% (more)** |
| Fonts transferred | 67.0 KB | 81.7 KB | **+22% (more)** |
| Total transferred at load | 767.9 KB | 110.8 KB | −86% (6.9× less) |
| Requests at load | 52 | 5 | −90% (10.4× less) |
| Total transferred after full scroll | 789.6 KB | 110.8 KB | −86% (7.1× less) |
| TTFB median (50 sequential) | 7.3 ms | 3.9 ms | 1.9× faster |
| Throughput (32 concurrent, 10 s) | 244 req/s | 324 req/s | 1.3× more |

### API reference (long) (`/docs/api` vs `/docs/api`)

| Metric | Old (Next.js) | New (Astro) | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile performance score | 100 | 100 | same |
| FCP (mobile) | 1.25 s | 817 ms | 1.5× faster |
| LCP (mobile) | 1.25 s | 817 ms | 1.5× faster |
| TBT (mobile) | 33 ms | 38 ms | **+6 ms (worse)** |
| CLS (mobile) | 0.000 | 0.000 | same |
| Speed Index (mobile) | 1.25 s | 817 ms | 1.5× faster |
| Total byte weight (LH) | 725.8 KB | 124.8 KB | −83% (5.8× less) |
| JS transferred (LH) | 385.3 KB | 4.9 KB | −99% (78.7× less) |
| Requests (LH) | 51 | 5 | −90% (10.2× less) |
| Lighthouse desktop performance score | 100 | 100 | same |
| LCP (desktop) | 366 ms | 263 ms | 1.4× faster |
| TBT (desktop) | 0 ms | 0 ms | same |
| Script time to load, 4× CPU | 396 ms | 21 ms | 19.1× faster |
| Main-thread task time to load, 4× CPU | 1.53 s | 472 ms | 3.2× faster |
| Layout + style to load, 4× CPU | 577 ms | 236 ms | 2.4× faster |
| JS heap after load (after GC) | 6.7 MB | 1.1 MB | −83% (5.8× less) |
| Script time, scroll + hover, 4× CPU | 231 ms | 35 ms | 6.6× faster |
| Task time, scroll + hover, 4× CPU | 3.58 s | 1.47 s | 2.4× faster |
| Layout + style, scroll + hover, 4× CPU | 798 ms | 112 ms | 7.1× faster |
| Page height scrolled | 11,649 px | 13,449 px |  |
| Script time to load, unthrottled | 77 ms | 4.3 ms | 17.7× faster |
| Task time to load, unthrottled | 310 ms | 86 ms | 3.6× faster |
| Task time, scroll + hover, unthrottled | 1.12 s | 502 ms | 2.2× faster |
| JS transferred (compressed) | 385.3 KB | 4.9 KB | −99% (78.7× less) |
| JS uncompressed | 1.17 MB | 10.4 KB | −99% (114.4× less) |
| CSS files transferred | 22.6 KB | 0.0 KB | −100% (none) |
| HTML transferred | 33.0 KB | 35.1 KB | **+6% (more)** |
| HTML uncompressed (new inlines its CSS) | 370.8 KB | 206.6 KB | −44% (1.8× less) |
| Fonts transferred | 67.0 KB | 81.7 KB | **+22% (more)** |
| Total transferred at load | 785.7 KB | 123.8 KB | −84% (6.3× less) |
| Requests at load | 52 | 5 | −90% (10.4× less) |
| Total transferred after full scroll | 785.7 KB | 123.8 KB | −84% (6.3× less) |
| TTFB median (50 sequential) | 10 ms | 4.0 ms | 2.5× faster |
| Throughput (32 concurrent, 10 s) | 99 req/s | 255 req/s | 2.6× more |

### Getting started (`/docs/getting-started` vs `/docs/getting-started`)

| Metric | Old (Next.js) | New (Astro) | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile performance score | 100 | 100 | same |
| FCP (mobile) | 1.10 s | 802 ms | 1.4× faster |
| LCP (mobile) | 1.10 s | 802 ms | 1.4× faster |
| TBT (mobile) | 22 ms | 7 ms | −16 ms |
| CLS (mobile) | 0.000 | 0.000 | same |
| Speed Index (mobile) | 1.21 s | 802 ms | 1.5× faster |
| Total byte weight (LH) | 706.5 KB | 132.5 KB | −81% (5.3× less) |
| JS transferred (LH) | 385.3 KB | 7.5 KB | −98% (51.1× less) |
| Requests (LH) | 51 | 7 | −86% (7.3× less) |
| Lighthouse desktop performance score | 100 | 100 | same |
| LCP (desktop) | 326 ms | 232 ms | 1.4× faster |
| TBT (desktop) | 0 ms | 0 ms | same |
| Script time to load, 4× CPU | 349 ms | 17 ms | 20.3× faster |
| Main-thread task time to load, 4× CPU | 1.07 s | 384 ms | 2.8× faster |
| Layout + style to load, 4× CPU | 252 ms | 165 ms | 1.5× faster |
| JS heap after load (after GC) | 6.1 MB | 1.1 MB | −82% (5.4× less) |
| Script time, scroll + hover, 4× CPU | 5.2 ms | 8.5 ms | **1.6× slower** |
| Task time, scroll + hover, 4× CPU | 17 ms | 261 ms | **15.5× slower** |
| Layout + style, scroll + hover, 4× CPU | 0.0 ms | 50 ms | **+50 ms (old: none)** |
| Page height scrolled | 900 px | 3,188 px |  |
| Script time to load, unthrottled | 63 ms | 3.9 ms | 16.3× faster |
| Task time to load, unthrottled | 234 ms | 79 ms | 3.0× faster |
| Task time, scroll + hover, unthrottled | 6.5 ms | 94 ms | **14.6× slower** |
| JS transferred (compressed) | 385.3 KB | 7.5 KB | −98% (51.1× less) |
| JS uncompressed | 1.17 MB | 12.9 KB | −99% (92.7× less) |
| CSS files transferred | 22.6 KB | 0.0 KB | −100% (none) |
| HTML transferred | 13.7 KB | 40.1 KB | **+193% (more)** |
| HTML uncompressed (new inlines its CSS) | 70.4 KB | 246.0 KB | **+249% (more)** |
| Fonts transferred | 67.0 KB | 81.7 KB | **+22% (more)** |
| Total transferred at load | 766.4 KB | 131.5 KB | −83% (5.8× less) |
| Requests at load | 52 | 7 | −87% (7.4× less) |
| Total transferred after full scroll | 766.4 KB | 131.5 KB | −83% (5.8× less) |
| TTFB median (50 sequential) | 7.3 ms | 3.9 ms | 1.9× faster |
| Throughput (32 concurrent, 10 s) | 251 req/s | 221 req/s | **−12% (worse)** |

### Build and deploy

| Metric | Old (Next.js) | New (Astro) | Change |
| --- | ---: | ---: | --- |
| Clean production build (wall clock) | 37.86 s | 25.07 s | 1.5× faster |
| Build output on disk | 85.50 MB | 9.14 MB | −89% (9.4× less) |
| Files in build output | 2199 | 126 | −94% (17.5× less) |
| Static assets uploaded | 1.70 MB | 9.14 MB | **+439% (more)** |
| Worker script uploaded | 29.81 MB | 0.0 KB | −100% (none) |
| Direct production dependencies | 8 | 5 | −38% (1.6× less) |
| Transitive production packages (bun.lock) | 485 | 178 | −63% (2.7× less) |

