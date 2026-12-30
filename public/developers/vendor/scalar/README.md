# Scalar API Reference (vendored)

`standalone.js` is `dist/browser/standalone.js` from
[`@scalar/api-reference`](https://www.npmjs.com/package/@scalar/api-reference)
**1.89.0** (MIT, see `LICENSE` and `THIRD_PARTY_NOTICES`), unchanged.

SHA-256: `022dce79c4b43771ac3cc1e2e258c6c6267eab683aaa00369e9a358aa7ba1ecd`

It is served from here, not a CDN, because the Developer Portal holds a
developer's key and access token in page memory and its Content Security
Policy allows only the API's own origin (see `src/developer-portal/portal.ts`).

To update: `npm pack @scalar/api-reference@<version>`, copy
`package/dist/browser/standalone.js`, `LICENSE` and `THIRD_PARTY_NOTICES`
here, update the version and hash above, and check the reference in both
themes at `/developers/reference`.
