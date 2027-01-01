# Changelog

## [0.7.2](https://github.com/georgehadji/Jobber/compare/web-v0.7.1...web-v0.7.2) (2027-01-01)


### Bug Fixes

* **web:** stop the usage check from freezing the server ([c1bbb0f](https://github.com/georgehadji/Jobber/commit/c1bbb0fb954a9bec7ffb8bbb3aa027c2935ce53c))
* **web:** stop the usage check from freezing the server ([0e63c59](https://github.com/georgehadji/Jobber/commit/0e63c591be9a13681ed44a7724918d8d11751a54))

## [0.7.1](https://github.com/georgehadji/Jobber/compare/web-v0.7.0...web-v0.7.1) (2027-01-01)


### Bug Fixes

* **deps:** update web and dashboard packages with known vulnerabilities ([94dee3f](https://github.com/georgehadji/Jobber/commit/94dee3fcf67f0db85c0eaa104f11f7386f7137d9))
* **deps:** update web and dashboard packages with known vulnerabilities ([0f8a212](https://github.com/georgehadji/Jobber/commit/0f8a212fb52585aa11b216d4969ea357ad4f4359))

## [0.7.0](https://github.com/georgehadji/Jobber/compare/web-v0.6.1...web-v0.7.0) (2026-12-23)


### Features

* **web:** derive every status list from states.yml via one registry (Phase 4.1) ([f8d678d](https://github.com/georgehadji/Jobber/commit/f8d678da0b7e5680fb06b2a7835302f981ec3e41))


### Bug Fixes

* scan drops real jobs, and posting text is not treated as untrusted ([31e7ea3](https://github.com/georgehadji/Jobber/commit/31e7ea391c2e6261b4139635d218954c236da3ff))
* **scan:** stop dropping non-Latin roles and burying unreachable postings ([8cfda01](https://github.com/georgehadji/Jobber/commit/8cfda01c115aaa690b9027f7850cccdd7de75339))
* **web:** clear explore phase timers on reset/unmount/new run ([272bbe8](https://github.com/georgehadji/Jobber/commit/272bbe81e152750eea1620200977596545617e55))
* **web:** job done only on explicit done event ([f21e39a](https://github.com/georgehadji/Jobber/commit/f21e39a17008889f7cefbab08b972dce136fe25c))
* **web:** status writes report failure honestly ([61816f5](https://github.com/georgehadji/Jobber/commit/61816f5fabf9f63789d1f33c57c44af445e5c359))
* **web:** terminal status offers no change options; correction only for live states ([59e2079](https://github.com/georgehadji/Jobber/commit/59e207954d2755c17579ceb99a3d5808fd23a2b2))

## [0.6.1](https://github.com/georgehadji/Jobber/compare/web-v0.6.0...web-v0.6.1) (2026-10-22)


### Bug Fixes

* **web:** guard /api with a Host/Origin proxy, bind loopback, validate /api/run ([30a718d](https://github.com/georgehadji/Jobber/commit/30a718dc41deb9c3bf964eac7b36eee713830b64))
* **web:** guard /api with a Host/Origin proxy, bind loopback, validate /api/run ([3f16a36](https://github.com/georgehadji/Jobber/commit/3f16a361b1d808580898673cf28c1a92a276ce8c))
* **web:** harden the apply driver - structural submit guard, no Enter, ref check, origin pin, SSRF guard ([57c7cff](https://github.com/georgehadji/Jobber/commit/57c7cff959e5f8a919350980879851b940141ae4))
* **web:** harden the apply driver - structural submit guard, no Enter, ref check, origin pin, SSRF guard ([bfce54f](https://github.com/georgehadji/Jobber/commit/bfce54f4ea9bfea5303452f21f51741eebd54dad))
* **web:** least-privilege agent tools, safe writers, status via set-status ([fb5f864](https://github.com/georgehadji/Jobber/commit/fb5f864b64a7580ba04f15881f6ed6ffcc9232e9))
* **web:** least-privilege agent tools, safe writers, status via set-status ([d8396ff](https://github.com/georgehadji/Jobber/commit/d8396ff1306d6d70716d48698f7dfaae9a53c3fd))
* **web:** linear untrusted-fence escape (CodeQL), followups test runs without root deps ([ffef4b9](https://github.com/georgehadji/Jobber/commit/ffef4b9f8983647181adb0d387cb47839219c161))

## [0.6.0](https://github.com/georgehadji/Jobber/compare/web-v0.5.0...web-v0.6.0) (2026-10-21)


### Features

* implement IMPROVEMENT-PLAN.md — scoring loop, policies, and module shape ([6528cc9](https://github.com/georgehadji/Jobber/commit/6528cc997e0289c5f5c70fe57b97b466a31513f5))


### Bug Fixes

* apply-drive's never-submit guard misses icon-only submit buttons (B10-D1) ([#34](https://github.com/georgehadji/Jobber/issues/34)) ([543c788](https://github.com/georgehadji/Jobber/commit/543c788deed1c0ac6d56193a6ce7089831c70456))

## [0.5.0](https://github.com/santifer/jobber/compare/web-v0.4.0...web-v0.5.0) (2026-07-30)


### Features

* **compliance:** check-table-freshness.mjs — staleness validator for jurisdiction tables (closes [#2036](https://github.com/santifer/jobber/issues/2036)) ([1e83f67](https://github.com/santifer/jobber/commit/1e83f6711e5e1587fc1d220b40eb925b8ef73542))
* **oferta/apply:** immigration-status requirement overreach — jurisdiction table + posting signal + form warning ([2a681d1](https://github.com/santifer/jobber/commit/2a681d129a5ad2fb1b191072dac74a0a90ea6cb5))
* **oferta/apply:** jurisdiction-prohibited content signal — table + Block G + apply-form warning ([d8dac75](https://github.com/santifer/jobber/commit/d8dac7589b228051abe79ca3acf4014cf8b9c6fb))
* **oferta:** agency licensing check — jurisdiction table + registry pointer for agency-mediated postings (closes [#2037](https://github.com/santifer/jobber/issues/2037)) ([10bf77f](https://github.com/santifer/jobber/commit/10bf77fb7c5c2f8eb6ca1a03ba91736f5bf95ca3))


### Bug Fixes

* **web:** add Hired to the states.ts FALLBACK so the degraded path accepts it ([#2282](https://github.com/santifer/jobber/issues/2282)) ([fd112c9](https://github.com/santifer/jobber/commit/fd112c972d23cf0028e0411f36f67b1adf5520db))
* **web:** label-aware pipeline.md reader — posted:/trust:/note: never misread as columns ([6c75d9a](https://github.com/santifer/jobber/commit/6c75d9aa03c919803ffe6939b2ba6f1cf7238db6))
* **web:** propagate the Hired terminal-success state across the whole dashboard ([#2250](https://github.com/santifer/jobber/issues/2250)) ([29503dc](https://github.com/santifer/jobber/commit/29503dca07c4f1725675299db48685565f159acb))

## [0.4.0](https://github.com/santifer/jobber/compare/web-v0.3.0...web-v0.4.0) (2026-07-28)


### Features

* **providers:** add VDAB zero-auth provider ([#2084](https://github.com/santifer/jobber/issues/2084)) ([6164384](https://github.com/santifer/jobber/commit/6164384768fa47b7e164e2c36f53e86b2fd620cc))


### Bug Fixes

* **deps:** update dependency next to v16.2.11 [security] ([#2198](https://github.com/santifer/jobber/issues/2198)) ([b6d1c87](https://github.com/santifer/jobber/commit/b6d1c871d985c278af51d26fa51ef09274c1076b))
* **web:** resolve nested postcss and sharp advisories via overrides ([#2216](https://github.com/santifer/jobber/issues/2216)) ([ec02af8](https://github.com/santifer/jobber/commit/ec02af816abc81b500475f81bf1c2753727a1e79))

## [0.3.0](https://github.com/santifer/jobber/compare/web-v0.2.0...web-v0.3.0) (2026-07-07)


### Features

* **patterns:** per-agency advance-rate analysis from the Via channel ([b6ce551](https://github.com/santifer/jobber/commit/b6ce551e4404f15b20404ecc642886cfe8a2c4c5))
* **tracker:** Via channel — end employer vs recruiter/agency intermediary ([#1599](https://github.com/santifer/jobber/issues/1599)) ([b66c0b4](https://github.com/santifer/jobber/commit/b66c0b4a76e9f3738bbddac2ebeb612053e0a9cc))


### Bug Fixes

* **deps:** update npm dependencies ([#1593](https://github.com/santifer/jobber/issues/1593)) ([253c571](https://github.com/santifer/jobber/commit/253c5719df403cdaa493db27cdd17349f54f7889))
* **tracker:** retrofit remaining positional readers onto the shared header-aware parser ([#1598](https://github.com/santifer/jobber/issues/1598)) ([369a5ff](https://github.com/santifer/jobber/commit/369a5ffcf6623750fcbedbd16be7d3c1c84f1111))
* **web:** 44px tap-targets at the component level ([#1629](https://github.com/santifer/jobber/issues/1629)) ([388542f](https://github.com/santifer/jobber/commit/388542f3c0a2f82eeac83be8db5b616c213225b9))
* **web:** contrast tokens — AA across both themes ([#1627](https://github.com/santifer/jobber/issues/1627)) ([ee89bea](https://github.com/santifer/jobber/commit/ee89bea997702d40d1cc01620f727bbb66146b9b))
* **web:** portals copy + analytics semantics ([#1628](https://github.com/santifer/jobber/issues/1628)) ([f8daa19](https://github.com/santifer/jobber/commit/f8daa19d8ea164dd2bbb63834f2d048a34ccaa63))
* **web:** ux-audit cleanup — CostBadge global CSS + last sub-44 stragglers ([#1648](https://github.com/santifer/jobber/issues/1648)) ([786b960](https://github.com/santifer/jobber/commit/786b960c2761e88a534886eafdc9d59f82aba56b))

## [0.2.0](https://github.com/santifer/jobber/compare/web-v0.1.0...web-v0.2.0) (2026-07-05)


### Features

* experimental local-first web UI (opt-in alpha) ([#1451](https://github.com/santifer/jobber/issues/1451)) ([1791dc4](https://github.com/santifer/jobber/commit/1791dc4e3a14aeb10decd852c927bb636aefe00d))
* **pipeline:** optional per-offer note in the pipeline writer ([#1483](https://github.com/santifer/jobber/issues/1483)) ([6435b1a](https://github.com/santifer/jobber/commit/6435b1a4dc93a9d441df8768e481d878e3309ae3))
* **web:** Config microcopy humanized (P1.5) ([#1538](https://github.com/santifer/jobber/issues/1538)) ([8ae3475](https://github.com/santifer/jobber/commit/8ae347502b8380692a5f80f490bc59f20d1c8491))
* **web:** cost affordance — CostBadge muted (P1.6) ([#1536](https://github.com/santifer/jobber/issues/1536)) ([b212bb3](https://github.com/santifer/jobber/commit/b212bb3591de4c374347dec40fc400c4d6ab9bda))
* **web:** dedupe bug reports at write — stable fingerprint + click-gated similar-issue search ([#1473](https://github.com/santifer/jobber/issues/1473)) ([e13a4f3](https://github.com/santifer/jobber/commit/e13a4f37d6df9d21c0acca1d1716993df036e01d))
* **web:** empty-state free-scan button (P0.1) ([#1534](https://github.com/santifer/jobber/issues/1534)) ([28f12e3](https://github.com/santifer/jobber/commit/28f12e39e3e41104bb7a1f3650a0a508701f82fe))
* **web:** extract cleanChips to a tested module + tab/CR paste delimiter ([#1516](https://github.com/santifer/jobber/issues/1516)) ([7e676f4](https://github.com/santifer/jobber/commit/7e676f403e16c84231bb08669c79218615a88c83))
* **web:** inbox triage — Abundance → Triage → Shortlist → Opt-in Score ([#1569](https://github.com/santifer/jobber/issues/1569)) ([f1e6cc0](https://github.com/santifer/jobber/commit/f1e6cc0ef2dae1f134e9d6bbb152611107a36308))
* **web:** mobile tap-targets ≥44px + FAB clearance ([#1542](https://github.com/santifer/jobber/issues/1542)) ([7f6fd1c](https://github.com/santifer/jobber/commit/7f6fd1c8f34fd0137a995bd2bb4b1f295c8a9303))
* **web:** orange hierarchy — brand-soft Mark-applied + inbox cost legend (P1.4) ([#1537](https://github.com/santifer/jobber/issues/1537)) ([85d8290](https://github.com/santifer/jobber/commit/85d829018c7b7225a1bbd547c53b817fd165924d))
* **web:** report progressive disclosure (P0.3+P1.8) ([#1535](https://github.com/santifer/jobber/issues/1535)) ([30fa1d1](https://github.com/santifer/jobber/commit/30fa1d19d00bf9a269adcef6778c52a1627d668c))
* **web:** richer bug-report diagnostics — data-shape fingerprint, core version, API errors ([#1469](https://github.com/santifer/jobber/issues/1469)) ([6a13d8a](https://github.com/santifer/jobber/commit/6a13d8a7a5448c5f488cac1631a1da471c070335))


### Bug Fixes

* correctness sweep across tracker, providers, and eval reporting ([#1528](https://github.com/santifer/jobber/issues/1528)) ([bd2a44f](https://github.com/santifer/jobber/commit/bd2a44f4ee1ea6c6def70200d7750969e67ebadf)), closes [#1527](https://github.com/santifer/jobber/issues/1527)
* **web:** bump FOLLOW-UPS DUE tap-targets to 44px on mobile ([#1568](https://github.com/santifer/jobber/issues/1568)) ([f5e8362](https://github.com/santifer/jobber/commit/f5e836268c8a16707566becb51675d0b52a670dd))
* **web:** pin turbopack.root to prevent Windows postcss OOM ([#1530](https://github.com/santifer/jobber/issues/1530)) ([8560153](https://github.com/santifer/jobber/commit/8560153ad8aa37a3993418d32f951f25c868c6c4))
* **web:** point the 'Get one free' link at the free-AI-engine guide ([#1540](https://github.com/santifer/jobber/issues/1540)) ([8369b40](https://github.com/santifer/jobber/commit/8369b4001ba63be78818240b9dbc3aa94aebe2e8))
* **web:** restore the report-a-bug kit lost between the RC branch and main ([#1456](https://github.com/santifer/jobber/issues/1456)) ([b11231f](https://github.com/santifer/jobber/commit/b11231ffc77dfbd36b745b35df0b6ded3bb73720))
