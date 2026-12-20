# Third-Party Notices

## NSRingo/WeatherKit

Portions of this project are adapted from the source code and release artifacts of:

- Project: [NSRingo/WeatherKit](https://github.com/NSRingo/WeatherKit)
- Relevant source tag: [`v3.2.2`](https://github.com/NSRingo/WeatherKit/tree/v3.2.2)
- Relevant release artifact: [`response.bundle.js` from v3.1.0](https://github.com/NSRingo/WeatherKit/releases/tag/v3.1.0)
- WK3 wire layout and compatibility patches: [v4.0.0-beta5](https://github.com/NSRingo/WeatherKit/releases/tag/v4.0.0-beta5) and [upstream `febf3c7`](https://github.com/NSRingo/WeatherKit/commit/febf3c753ad518cc61610e6be554e1f51d2f965f)
- License: [Apache License 2.0](./LICENSE)

The weather-alert integration is adapted from the upstream v3.2.2 source. Caiyun realtime alert extraction and level codes are adapted from [ColorfulClouds.mjs at febf3c7](https://github.com/NSRingo/WeatherKit/blob/febf3c753ad518cc61610e6be554e1f51d2f965f/src/class/ColorfulClouds.mjs) for the proxy’s blocked-page fallback. Separately, [`src/proto/apple/wk2.js`](./src/proto/apple/wk2.js) remains adapted from `response.bundle.js` distributed with the upstream v3.1.0 release and was subsequently modified for weatherkit-proxy. In this repository, references to `response.bundle.js` mean that NSRingo/WeatherKit release artifact, not an Apple-distributed file.

[`src/proto/apple/wk3.mjs`](./src/proto/apple/wk3.mjs) records the field slots and enum values for the six proxied products found in the public v4.0.0-beta5 `response.bundle.js`. The proxy reads and writes those layouts using its existing FlatBuffers dependency.

The upstream portions and this project's modifications are distributed under the Apache License 2.0. A copy of that license is included in [`LICENSE`](./LICENSE).

The monochrome logo in [`assets/weatherkit-proxy.svg`](./assets/weatherkit-proxy.svg) is an original project asset. It is not an Apple logo, WeatherKit icon, or modification of an Apple-owned graphic.

## patrickyanxxxxx/WeatherKit-WK3

The strict weather-alert matching, event-locator design and air-quality numeric
protections were adapted from [WeatherKit-WK3](https://github.com/patrickyanxxxxx/WeatherKit-WK3)
at commit [`24c3f93`](https://github.com/patrickyanxxxxx/WeatherKit-WK3/commit/24c3f9311f051a9df9465238ee85b4a5f2c4f9c2),
by Patrick Yan and its upstream contributors, under the Apache License 2.0.
The reference credits Horatio's [NSRingo/WeatherKit PR #107](https://github.com/NSRingo/WeatherKit/pull/107)
(`831852f`) for required-input protections and air-quality algorithm corrections;
that attribution is retained here.

These portions were modified for this repository's v2/v3 codecs, server-side
proxy routes, established Apple-field preservation and compatibility with
existing client rewrite rules. A copy of the license is included in
[`LICENSE`](./LICENSE).

## Apple

Apple, WeatherKit, iOS, macOS and related names are trademarks of Apple Inc.

References to those names identify the services and platforms with which the project is designed to work. This project is independent and is not affiliated with, endorsed by, or sponsored by Apple Inc.
