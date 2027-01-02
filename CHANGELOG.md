# Changelog

## [2.7.0](https://github.com/ANT1OFF/gram/compare/v2.6.0...v2.7.0) (2027-01-02)


### Features

* run Antigravity and OpenCode threads in full, and move a thread to another agent ([#1510](https://github.com/ANT1OFF/gram/issues/1510)) ([30aa03a](https://github.com/ANT1OFF/gram/commit/30aa03a649ae04235d7890638480de2fdf0f4835))


### Bug Fixes

* preserve idle compaction across a session restart ([#1505](https://github.com/ANT1OFF/gram/issues/1505)) ([9cd92f8](https://github.com/ANT1OFF/gram/commit/9cd92f8fb6d5019396845c0ae90031f3ebc5a4d5))


### Performance Improvements

* reuse Docker dependency layers and isolated server fixtures ([#1509](https://github.com/ANT1OFF/gram/issues/1509)) ([3a2a8c2](https://github.com/ANT1OFF/gram/commit/3a2a8c2b08d771c2ee189139f44ae354aff8b514))

## [2.6.0](https://github.com/ANT1OFF/gram/compare/v2.5.0...v2.6.0) (2026-12-31)


### Features

* let a thread work towards a number, group its subagents, and check repositories more strictly ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **goals:** hold a thread to a number that Gram measures after each change ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **subagents:** put several subagents behind one bar, and let Codex, Grok Build and OpenCode helpers run and ask as their thread does ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **permissions:** rename the levels to Allow all, Allow edits, Ask first, Ask before merging and Allow ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **worktrees:** start a thread again from the default branch when its own branch is gone ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **codex:** give each thread an app-server of its own ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **labs:** cut old tool outputs in Gram's database, off by default ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **agents:** remove GitHub Copilot as an agent, and the private screen for agents ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))


### Bug Fixes

* **git:** run none of the programs a repository's config can name in Gram's own git calls ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **device:** end a here-document where the shell does in the facts beside a command ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **companion:** keep Allow on a request that fits when its height rounds up by a pixel ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **dictation:** keep the words when the microphone goes away ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))
* **threads:** tell a session that came back older than its thread what it missed ([#1503](https://github.com/ANT1OFF/gram/issues/1503)) ([3d117c4](https://github.com/ANT1OFF/gram/commit/3d117c42eae381290b441c86e98a7f40d188c50a))

## [2.5.0](https://github.com/ANT1OFF/gram/compare/v2.4.0...v2.5.0) (2026-12-30)


### Features

* show a sent message at once, keep it through a dropped connection, and open long thread lists faster ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **agents:** follow Claude Code's own point for compacting a session ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **device:** ask about your own computer in the conversation, and allow commands for a while or for as long as a worker lasts where the app offers it ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **orchestrator:** share a hosted worker machine by default, and offer Together or One each ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **orchestrator:** start new workspaces with memory updates that run when asked and apply themselves ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **server:** give a heavy job's turn back when its command ends ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))


### Bug Fixes

* **agents:** carry on when Codex misses the end of a finished turn ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **device:** dial again when a connection falls silent, and keep it for as long as a command may take ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **git:** give one answer for a worktree when a repository's own git config is checked ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **git:** let a clearly refused merge hold no other one back ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **server:** leave archived threads at rest when their machine restarts ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **server:** save more work when a machine stops, and say when a folder can't be saved ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **server:** try a stalled comparison of shared folders again, and a first clone whose connection broke ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))
* **web:** keep steers and worker cards in their place in the conversation ([#1499](https://github.com/ANT1OFF/gram/issues/1499)) ([f590039](https://github.com/ANT1OFF/gram/commit/f5900390cc53688b45a09adec53c8e9472dad92b))

## [2.4.0](https://github.com/ANT1OFF/gram/compare/v2.3.0...v2.4.0) (2026-12-27)


### Features

* keep each person's own look and shortcuts, let one yes cover several apps, and carry on by itself after a stop ([#1493](https://github.com/ANT1OFF/gram/issues/1493)) ([19518a3](https://github.com/ANT1OFF/gram/commit/19518a30f38eeb54ae2e7ea6de485f64caeaf298))
* **agents:** let Grok in Auto list names and run scripts that only compute without asking ([#1493](https://github.com/ANT1OFF/gram/issues/1493)) ([19518a3](https://github.com/ANT1OFF/gram/commit/19518a30f38eeb54ae2e7ea6de485f64caeaf298))
* **embedding:** let an app that mounts Gram's web app add a control for one workspace ([#1495](https://github.com/ANT1OFF/gram/issues/1495)) ([4ddb3a3](https://github.com/ANT1OFF/gram/commit/4ddb3a32c97a3e109434224d022c8d3c2238aa2e))
* **embedding:** let a Done given through an embedding app be taken back ([#1495](https://github.com/ANT1OFF/gram/issues/1495)) ([4ddb3a3](https://github.com/ANT1OFF/gram/commit/4ddb3a32c97a3e109434224d022c8d3c2238aa2e))
* **server:** try an orchestrator that can't be reached again at growing waits, at most 8 hours apart ([#1493](https://github.com/ANT1OFF/gram/issues/1493)) ([19518a3](https://github.com/ANT1OFF/gram/commit/19518a30f38eeb54ae2e7ea6de485f64caeaf298))
* **web:** go from a reviewed change straight to Ship ([#1493](https://github.com/ANT1OFF/gram/issues/1493)) ([19518a3](https://github.com/ANT1OFF/gram/commit/19518a30f38eeb54ae2e7ea6de485f64caeaf298))


### Bug Fixes

* pause idle machines of a signed-in server, let machines rest after a failed turn, and read shell patterns more strictly ([#1495](https://github.com/ANT1OFF/gram/issues/1495)) ([4ddb3a3](https://github.com/ANT1OFF/gram/commit/4ddb3a32c97a3e109434224d022c8d3c2238aa2e))
* **agents:** look through a very long command at once ([#1493](https://github.com/ANT1OFF/gram/issues/1493)) ([19518a3](https://github.com/ANT1OFF/gram/commit/19518a30f38eeb54ae2e7ea6de485f64caeaf298))
* **device:** end commands in a lent folder when the desktop app quits or restarts for an update ([#1495](https://github.com/ANT1OFF/gram/issues/1495)) ([4ddb3a3](https://github.com/ANT1OFF/gram/commit/4ddb3a32c97a3e109434224d022c8d3c2238aa2e))
* **device:** keep a folder allowed beforehand working unless another person wrote in the thread ([#1495](https://github.com/ANT1OFF/gram/issues/1495)) ([4ddb3a3](https://github.com/ANT1OFF/gram/commit/4ddb3a32c97a3e109434224d022c8d3c2238aa2e))

## [2.3.0](https://github.com/ANT1OFF/gram/compare/v2.2.0...v2.3.0) (2026-12-23)


### Features

* **companion:** put Astra beside Mist cards and simplify the composer ([#1488](https://github.com/ANT1OFF/gram/issues/1488)) ([e3476c5](https://github.com/ANT1OFF/gram/commit/e3476c5050f9dd81082e5261e42a9ad771390cb7))
* say in plain words what an approval does, and keep replies on restart ([#1491](https://github.com/ANT1OFF/gram/issues/1491)) ([92426ea](https://github.com/ANT1OFF/gram/commit/92426ea0160328805dadbaea755974efe070bbfb))
* **device:** offer to lend a folder when an agent on a hosted server wants your computer, and ask on a card in the app ([#1491](https://github.com/ANT1OFF/gram/issues/1491)) ([92426ea](https://github.com/ANT1OFF/gram/commit/92426ea0160328805dadbaea755974efe070bbfb))
* **web:** one screen for working in a project ([#1487](https://github.com/ANT1OFF/gram/issues/1487)) ([ad78733](https://github.com/ANT1OFF/gram/commit/ad78733f29ea3d78d04b89197f99a43601203525))
* **web:** workspace settings as a dialog, and names for hosted machines ([#1490](https://github.com/ANT1OFF/gram/issues/1490)) ([0543e68](https://github.com/ANT1OFF/gram/commit/0543e68d2d0e640a92b2618d8445bbc076962de8))


### Bug Fixes

* **agents:** name each extra permission a Codex approval grants, and offer no Allow when one can't be shown ([#1491](https://github.com/ANT1OFF/gram/issues/1491)) ([92426ea](https://github.com/ANT1OFF/gram/commit/92426ea0160328805dadbaea755974efe070bbfb))
* **orchestrator:** put a thread's work back when its folder holds other threads' worktrees ([#1491](https://github.com/ANT1OFF/gram/issues/1491)) ([92426ea](https://github.com/ANT1OFF/gram/commit/92426ea0160328805dadbaea755974efe070bbfb))
* **server:** read the thread list once at a start, not every thread ([#1491](https://github.com/ANT1OFF/gram/issues/1491)) ([92426ea](https://github.com/ANT1OFF/gram/commit/92426ea0160328805dadbaea755974efe070bbfb))

## [2.2.0](https://github.com/ANT1OFF/gram/compare/v2.1.1...v2.2.0) (2026-12-22)


### Features

* **companion:** show a hosted server's companion in the desktop window ([#1437](https://github.com/ANT1OFF/gram/issues/1437)) ([5215b64](https://github.com/ANT1OFF/gram/commit/5215b648288080079cb69d2fd715c74987faca5d))
* **hosts:** let a chat go on after its cleaned-up machine was removed ([#1468](https://github.com/ANT1OFF/gram/issues/1468)) ([a99c9ea](https://github.com/ANT1OFF/gram/commit/a99c9ea68542518e10b0049e16dcab0659215665))
* install a repository's dependencies before an agent's first turn ([#1476](https://github.com/ANT1OFF/gram/issues/1476)) ([2deb53a](https://github.com/ANT1OFF/gram/commit/2deb53a523a6386def2d046214d0e033df0a46b5))
* keep in the transcript that an agent's conversation wasn't found ([#1443](https://github.com/ANT1OFF/gram/issues/1443)) ([0bfc872](https://github.com/ANT1OFF/gram/commit/0bfc872a07a56500455dae9cc1b754d3e2f84dda))
* **orchestrator:** send the person only what is meant for them ([#1480](https://github.com/ANT1OFF/gram/issues/1480)) ([9e9acc9](https://github.com/ANT1OFF/gram/commit/9e9acc9bd523c2355559277db5afba7b27b8cc64))
* run a setup script that a hosted machine's provider saved for a repository ([#1478](https://github.com/ANT1OFF/gram/issues/1478)) ([f89405d](https://github.com/ANT1OFF/gram/commit/f89405d20e897de481fb2eca46a09b3dfad4c0fe))
* **server:** carry on a turn that a restart or a lost machine cut off ([#1448](https://github.com/ANT1OFF/gram/issues/1448)) ([5c735bc](https://github.com/ANT1OFF/gram/commit/5c735bc28ebc76de502aa094f3da7ca71af84b75))
* **server:** keep a thread's changes in the object store ([#1462](https://github.com/ANT1OFF/gram/issues/1462)) ([6e12013](https://github.com/ANT1OFF/gram/commit/6e120135e174de6060fc47c8e65dbcc2a76d3a29))
* **server:** keep joined machines' agents working while a headless Gram restarts ([#1444](https://github.com/ANT1OFF/gram/issues/1444)) ([81f44ac](https://github.com/ANT1OFF/gram/commit/81f44ac59718154451c97ac3fc835601a0b84073))
* **server:** keep orchestrator memory in a deployment's own store ([#1465](https://github.com/ANT1OFF/gram/issues/1465)) ([af81538](https://github.com/ANT1OFF/gram/commit/af81538a16a4e5cf2db4b14fc85aa6306276f4bc))
* **server:** let an outside scheduler list routines and watch for their events ([#1463](https://github.com/ANT1OFF/gram/issues/1463)) ([6809a8b](https://github.com/ANT1OFF/gram/commit/6809a8bc13c609a9f05fbab0e636973ed55eec58))
* **server:** open a thread's dev server on the person's own computer ([#1460](https://github.com/ANT1OFF/gram/issues/1460)) ([d53f6e4](https://github.com/ANT1OFF/gram/commit/d53f6e46eae0fc8386bfd83699786cfc7a402d6e))
* **server:** tell an outside scheduler which pull requests agents wait on ([#1461](https://github.com/ANT1OFF/gram/issues/1461)) ([b1c2eab](https://github.com/ANT1OFF/gram/commit/b1c2eab663520379d7c2b47593c9feae5f41668a))
* side chats, questions beside a thread that a read-only session answers ([#1481](https://github.com/ANT1OFF/gram/issues/1481)) ([276e8c0](https://github.com/ANT1OFF/gram/commit/276e8c0dd51e3bc632121c80092f4b37afa10cc4))
* **threads:** a plain chat view, with answers sent through message_user ([#1435](https://github.com/ANT1OFF/gram/issues/1435)) ([a58a50a](https://github.com/ANT1OFF/gram/commit/a58a50a597725f8128d75c527ba4cc9ef7b35458))


### Bug Fixes

* **agents:** stop passing Codex the removed exec_policy setting ([#1458](https://github.com/ANT1OFF/gram/issues/1458)) ([775620c](https://github.com/ANT1OFF/gram/commit/775620c6079f9a305f9e654c766955487b9af7e6))
* **companion:** keep the icon bright on hover and move Activity out of the top row ([#1469](https://github.com/ANT1OFF/gram/issues/1469)) ([7f80ff8](https://github.com/ANT1OFF/gram/commit/7f80ff8010c46bdaea6f4e9c5c67a0ae06368aee))
* **device:** dial a lent workspace again as soon as the person opens it ([#1455](https://github.com/ANT1OFF/gram/issues/1455)) ([253acf1](https://github.com/ANT1OFF/gram/commit/253acf16abbf345c9127c3998ac24ee0d710dc1a))
* **grok:** go on in a new session when a new machine lacks the old conversation ([#1474](https://github.com/ANT1OFF/gram/issues/1474)) ([8bb3297](https://github.com/ANT1OFF/gram/commit/8bb32970129c9d0ed52d7ea417de5ef5f9788336))
* **grok:** read a long connector answer in Auto without a card ([#1483](https://github.com/ANT1OFF/gram/issues/1483)) ([d105f84](https://github.com/ANT1OFF/gram/commit/d105f84d3c52010fc201d777b5d4e2bd3985ad18))
* leave an orchestrator alone whose agent doesn't know its model ([942da4a](https://github.com/ANT1OFF/gram/commit/942da4a6bc854178f1ac05cdd34ee390b43134f4))
* **opencode:** go on with the recent turns when a new machine lacks the old conversation ([#1479](https://github.com/ANT1OFF/gram/issues/1479)) ([b29b37b](https://github.com/ANT1OFF/gram/commit/b29b37b55399b2edbb8ee141539243caf1351c4c))
* **server:** check the lent browser without reconnecting Codex's other servers ([#1473](https://github.com/ANT1OFF/gram/issues/1473)) ([fd42e7e](https://github.com/ANT1OFF/gram/commit/fd42e7e42b28ccdd9a78f03974bf5ccf243a933b))
* **server:** keep companion pictures out of the object store ([#1456](https://github.com/ANT1OFF/gram/issues/1456)) ([d0acac8](https://github.com/ANT1OFF/gram/commit/d0acac84c1979270323b106fbad9e4b4672b1350))
* **server:** open a thread again after its merged branch was deleted ([#1467](https://github.com/ANT1OFF/gram/issues/1467)) ([ce4110f](https://github.com/ANT1OFF/gram/commit/ce4110f462ae2e73084a755b7d357c3f710af490))
* **server:** open the app while one thread's machine is away ([#1471](https://github.com/ANT1OFF/gram/issues/1471)) ([c53d2e1](https://github.com/ANT1OFF/gram/commit/c53d2e1c2e33ad5f4625f9dc8a84e68160a8dad5))
* stop retrying a thread that can't start, and say why Grok Build doesn't know its model ([#1472](https://github.com/ANT1OFF/gram/issues/1472)) ([d8d6062](https://github.com/ANT1OFF/gram/commit/d8d6062d87dd0e695f2f6a7ecfb3fdd395d38dca))
* wake a stopped machine for a family-named session, and answer an unconfirmed steer ([#1464](https://github.com/ANT1OFF/gram/issues/1464)) ([c8a170a](https://github.com/ANT1OFF/gram/commit/c8a170a59c36f0b071b2a89aa8e8424b756aabce))
* **web:** keep an embedder's page when its title changes ([#1466](https://github.com/ANT1OFF/gram/issues/1466)) ([c5c436b](https://github.com/ANT1OFF/gram/commit/c5c436b41d699b340996331e45613e0fd240324d))
* **web:** keep the app up when code doesn't load ([942da4a](https://github.com/ANT1OFF/gram/commit/942da4a6bc854178f1ac05cdd34ee390b43134f4))


### Performance Improvements

* send tool output when its row is open ([#1477](https://github.com/ANT1OFF/gram/issues/1477)) ([888dcfb](https://github.com/ANT1OFF/gram/commit/888dcfb113aad66ef55d94b7f0ce8dda6512e11f))
* serve reconnecting windows and the embedded first page sooner ([#1457](https://github.com/ANT1OFF/gram/issues/1457)) ([942da4a](https://github.com/ANT1OFF/gram/commit/942da4a6bc854178f1ac05cdd34ee390b43134f4))
* start a server with a long history sooner ([#1470](https://github.com/ANT1OFF/gram/issues/1470)) ([3481235](https://github.com/ANT1OFF/gram/commit/3481235f128d56d603e38161e0f4961b588970d7))

## [2.1.1](https://github.com/ANT1OFF/gram/compare/v2.1.0...v2.1.1) (2026-12-22)


### Features

* **web:** let an embedding app keep a person's mode and palette ([#1438](https://github.com/ANT1OFF/gram/issues/1438)) ([b26fa6e](https://github.com/ANT1OFF/gram/commit/b26fa6ec441c672af76a0cb3442a9a1724b64d05))


### Bug Fixes

* count exit code 143 as a clean stop when Gram asked for it ([#1431](https://github.com/ANT1OFF/gram/issues/1431)) ([336ff19](https://github.com/ANT1OFF/gram/commit/336ff19b26d7dcb89d83c9d37fbf7a220e60c40d))
* end the OpenCode server a launcher script leaves behind ([#1446](https://github.com/ANT1OFF/gram/issues/1446)) ([19a4f37](https://github.com/ANT1OFF/gram/commit/19a4f378131c60c75c833b634a3c159114b4f06e))
* keep a queued message whose steer the agent never confirmed ([#1439](https://github.com/ANT1OFF/gram/issues/1439)) ([d6e3e84](https://github.com/ANT1OFF/gram/commit/d6e3e847ff7e16c7f26dbf8bc0cc7dd6542cd405))
* keep conflicting shared files through brief disconnects ([#1426](https://github.com/ANT1OFF/gram/issues/1426)) ([67fd04f](https://github.com/ANT1OFF/gram/commit/67fd04ff649b0340b6e9c39061cfe99454f39250))
* keep helper sentences that put a file name in backticks ([#1432](https://github.com/ANT1OFF/gram/issues/1432)) ([cf2fe42](https://github.com/ANT1OFF/gram/commit/cf2fe428db9d85af63ef71c5d51b2335a18e5179))
* keep steered messages and notices in the order they were asked for ([#1451](https://github.com/ANT1OFF/gram/issues/1451)) ([8679254](https://github.com/ANT1OFF/gram/commit/86792542758c1007b94d1db84b5ee59d679c7ec9))
* log GitHub's allowance once per window, not at every answer ([#1433](https://github.com/ANT1OFF/gram/issues/1433)) ([37fd249](https://github.com/ANT1OFF/gram/commit/37fd249c88fe2d2ffc0e828d7e010d6e05c3df56))
* look less often for a leftover agent while ps keeps failing ([#1452](https://github.com/ANT1OFF/gram/issues/1452)) ([c096c81](https://github.com/ANT1OFF/gram/commit/c096c81766b94a38b6c016b99644ada9b9a9e725))
* name the session that kept Gram from restarting for an update ([#1453](https://github.com/ANT1OFF/gram/issues/1453)) ([1c74cdf](https://github.com/ANT1OFF/gram/commit/1c74cdf673fe3597a190e23eee82ba3e04a04532))
* save a person's steer before it goes out ([#1440](https://github.com/ANT1OFF/gram/issues/1440)) ([96d8363](https://github.com/ANT1OFF/gram/commit/96d83635540dedd4700294a3a3b8ac06ab647736))
* **server:** read the thread list once for everyone who asks at the same time ([#1441](https://github.com/ANT1OFF/gram/issues/1441)) ([68ef505](https://github.com/ANT1OFF/gram/commit/68ef50564cd209670cf61c5b4fcb315671716c4b))
* settle a notice whose steer was overtaken before the agent answered ([#1436](https://github.com/ANT1OFF/gram/issues/1436)) ([5ba9279](https://github.com/ANT1OFF/gram/commit/5ba92791c308564237031f7bb06a1bdc8c66bc5b))
* use Claude family aliases in recommended models and settings ([#1427](https://github.com/ANT1OFF/gram/issues/1427)) ([cb8518e](https://github.com/ANT1OFF/gram/commit/cb8518e9fdd762034ab8184fde9f7e02e5623468))
* **web:** streamed text, tool calls and busy lists no longer flicker ([#1447](https://github.com/ANT1OFF/gram/issues/1447)) ([5f7caa4](https://github.com/ANT1OFF/gram/commit/5f7caa4289a55108c98864cde79831df09dc9aae))


### Performance Improvements

* check a transcript's file links without rereading the thread ([#1430](https://github.com/ANT1OFF/gram/issues/1430)) ([4510ff0](https://github.com/ANT1OFF/gram/commit/4510ff0619b7fb53a1afa7e09a0f3ac44ef1985d))
* read only a thread's opening to name it ([#1434](https://github.com/ANT1OFF/gram/issues/1434)) ([9fd47bf](https://github.com/ANT1OFF/gram/commit/9fd47bf358da314d8c2dada3a683a895325d3b46))

## [2.1.0](https://github.com/ANT1OFF/gram/compare/v2.0.0...v2.1.0) (2026-12-21)


### Features

* let Grok Build orchestrate workspaces at Full autonomy ([#1407](https://github.com/ANT1OFF/gram/issues/1407)) ([95d3f30](https://github.com/ANT1OFF/gram/commit/95d3f303f51987cfbcdbebdd45d2eb9e8d2d9454))
* move focus mode from View to the topbar ([#1411](https://github.com/ANT1OFF/gram/issues/1411)) ([be8c779](https://github.com/ANT1OFF/gram/commit/be8c7797d8413105669bd28c62098d704c53dd26))
* show worker commands on job cards and in the Jobs panel ([#1419](https://github.com/ANT1OFF/gram/issues/1419)) ([8d89653](https://github.com/ANT1OFF/gram/commit/8d896536d1e39f1ca68d4061ca943fb362a82d57))
* support Claude Opus 5.6 and Sonnet 5.6 with Agent SDK 0.3.354 ([#1424](https://github.com/ANT1OFF/gram/issues/1424)) ([8ba0503](https://github.com/ANT1OFF/gram/commit/8ba0503a0da649cf9621ee0db563fbacb76dd938))
* support mid-turn steering for Antigravity sessions with one outcome per steer ([#1421](https://github.com/ANT1OFF/gram/issues/1421)) ([84000c3](https://github.com/ANT1OFF/gram/commit/84000c3588b4c65648dc87cecbdc9ff28306f07d))
* **web:** answer Gram Companion approvals in a dock above the composer ([#1417](https://github.com/ANT1OFF/gram/issues/1417)) ([d62ba4b](https://github.com/ANT1OFF/gram/commit/d62ba4bf8ee06962ddb8f055eec2fbcd401df715))
* **web:** float the companion over the page, with screen and notification fixes ([#1422](https://github.com/ANT1OFF/gram/issues/1422)) ([0595f63](https://github.com/ANT1OFF/gram/commit/0595f638b79b7ae80af72941024b24c4f34590b2))


### Bug Fixes

* **companion:** keep the grabbed point under the pointer through drags and re-grabs ([#1416](https://github.com/ANT1OFF/gram/issues/1416)) ([70a5e9b](https://github.com/ANT1OFF/gram/commit/70a5e9b1ed5de33593d44731adf0e195bd9e974e))
* keep a merged worker live while its work goes on ([#1405](https://github.com/ANT1OFF/gram/issues/1405)) ([a4c52c5](https://github.com/ANT1OFF/gram/commit/a4c52c55d08062f1eeaefd68b72e00309b46110d))
* **server:** allow Full-autonomy profile orchestrators on Grok Build with DecisionHook ([#1408](https://github.com/ANT1OFF/gram/issues/1408)) ([f68d58f](https://github.com/ANT1OFF/gram/commit/f68d58f327fdfe282c57f87fb5ef0950743639e9))
* **shell:** keep the companion visible over maximized windows and during drags ([#1414](https://github.com/ANT1OFF/gram/issues/1414)) ([81ad694](https://github.com/ANT1OFF/gram/commit/81ad694adc9c9ac4781882cac1f80b5c27c149bb))
* **shell:** keep the link prompt above the window it blocks on Hyprland ([#1418](https://github.com/ANT1OFF/gram/issues/1418)) ([77e1dde](https://github.com/ANT1OFF/gram/commit/77e1ddeb7613899a0b6d0faaa73d2f778fa9c299))
* **web:** a dragged companion icon stays under the pointer, not a frame behind ([#1413](https://github.com/ANT1OFF/gram/issues/1413)) ([16fcdec](https://github.com/ANT1OFF/gram/commit/16fcdec1d02eedaa1fad8038290913d837af4d1a))
* **web:** keep the desktop companion steady on hover and press ([#1415](https://github.com/ANT1OFF/gram/issues/1415)) ([dfdb597](https://github.com/ANT1OFF/gram/commit/dfdb59757c0eb66ed9f784e75d9b845028cb5e16))
* **web:** the companion button no longer blinks off and on as the app boots ([#1412](https://github.com/ANT1OFF/gram/issues/1412)) ([0d5eb5a](https://github.com/ANT1OFF/gram/commit/0d5eb5a855a5f88ccd9d9fa63a237610627fd339))


### Performance Improvements

* **web:** open Help while the release notes load separately

## [2.0.0](https://github.com/ANT1OFF/gram/compare/v1.61.0...v2.0.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **kit:** one icon set: the pebble ([#1397](https://github.com/ANT1OFF/gram/issues/1397))

### Features

* companion mode ([#1273](https://github.com/ANT1OFF/gram/issues/1273)) ([05ec8ed](https://github.com/ANT1OFF/gram/commit/05ec8eddfbdd8237b1af79ab9ab99b790f773961))
* **kit:** a pebble an entity's editor can choose in place of its companion ([#1395](https://github.com/ANT1OFF/gram/issues/1395)) ([607ee21](https://github.com/ANT1OFF/gram/commit/607ee21c9285d53b99bec3d54cb4b2ab3e98565d))
* **kit:** generated icons and an Appearance slot for an embedding app ([#1394](https://github.com/ANT1OFF/gram/issues/1394)) ([d4285e2](https://github.com/ANT1OFF/gram/commit/d4285e271e8e7e9cd803362f0cc76824dda37c64))
* **kit:** one icon set: the pebble ([#1397](https://github.com/ANT1OFF/gram/issues/1397)) ([58dad50](https://github.com/ANT1OFF/gram/commit/58dad507cea700b9b30cd04a73aa1a4efdbd1d70))
* show worker jobs inline and open details in the Jobs tab ([#1404](https://github.com/ANT1OFF/gram/issues/1404)) ([941b520](https://github.com/ANT1OFF/gram/commit/941b52060f8cf561be241d6f3081ae18ea423098))
* update Antigravity model names and support Gemini Helium ([#1400](https://github.com/ANT1OFF/gram/issues/1400)) ([398510f](https://github.com/ANT1OFF/gram/commit/398510fe4770467fedae52410487477402502ce6))


### Bug Fixes

* jobs inherit the host's proxy settings ([#1403](https://github.com/ANT1OFF/gram/issues/1403)) ([1cbceda](https://github.com/ANT1OFF/gram/commit/1cbceda4845199aa80bd8a6c98bb31ba6628e345))
* the window tolerates a server stalled by child-process spawns ([#1401](https://github.com/ANT1OFF/gram/issues/1401)) ([66020df](https://github.com/ANT1OFF/gram/commit/66020df9faf0598e77e979978769c861c9dd79eb))

## [1.61.0](https://github.com/ANT1OFF/gram/compare/v1.60.0...v1.61.0) (2026-12-14)


### Features

* let a hosted site import a local agent login on the person's confirmation ([#1385](https://github.com/ANT1OFF/gram/issues/1385)) ([31e809f](https://github.com/ANT1OFF/gram/commit/31e809f0da7cb5782282d43b449a52137a7a324e))
* queue workers on named workspace locks and semaphores ([#1389](https://github.com/ANT1OFF/gram/issues/1389)) ([d9501ad](https://github.com/ANT1OFF/gram/commit/d9501adcfb0d23df683d4ee43e40cb932fe5a58a))
* show live worker jobs on the Board and in threads ([#1388](https://github.com/ANT1OFF/gram/issues/1388)) ([2886685](https://github.com/ANT1OFF/gram/commit/2886685bde4f0fd6efc8257d7da797c953809020))
* tighten the agent login's focus, cache and address checks ([#1390](https://github.com/ANT1OFF/gram/issues/1390)) ([7afc36c](https://github.com/ANT1OFF/gram/commit/7afc36c368b7f9fac0bf0a1a504d2568a66a486c))
* wake workers on job exit on their joined machine ([#1383](https://github.com/ANT1OFF/gram/issues/1383)) ([cfc7159](https://github.com/ANT1OFF/gram/commit/cfc71595d5212c3c5bdbb24260c9b9ff495b9488))
* wake workers on process exit, file events and lock release ([#1386](https://github.com/ANT1OFF/gram/issues/1386)) ([7e7085b](https://github.com/ANT1OFF/gram/commit/7e7085b5971475a885e35a242ccaa1ec6cd502f1))


### Bug Fixes

* deliver Waiting on you news when timestamps tie ([#1391](https://github.com/ANT1OFF/gram/issues/1391)) ([1bcce83](https://github.com/ANT1OFF/gram/commit/1bcce8373e3f83b7b3481d65c05c10959bc952d9))


### Performance Improvements

* split thread store slices, strip ledger timestamps, and enforce narrow subscriptions ([#1384](https://github.com/ANT1OFF/gram/issues/1384)) ([bddd255](https://github.com/ANT1OFF/gram/commit/bddd2554e9ae8228cf0ec5a5f1f9d5598ca5a6bf))

## [1.60.0](https://github.com/ANT1OFF/gram/compare/v1.59.0...v1.60.0) (2026-12-14)


### Features

* show subscription headroom by pool and worker model ([#1377](https://github.com/ANT1OFF/gram/issues/1377)) ([e09a067](https://github.com/ANT1OFF/gram/commit/e09a0675de29dac54126a36654b573a92ecddb2b))
* switch the workspace orchestrator to Antigravity at Full autonomy ([#1367](https://github.com/ANT1OFF/gram/issues/1367)) ([aba27ec](https://github.com/ANT1OFF/gram/commit/aba27ec50c10731c2ba60181093c737ae501651b))
* track Antigravity subscription limits and per-model token usage ([#1363](https://github.com/ANT1OFF/gram/issues/1363)) ([4676e5a](https://github.com/ANT1OFF/gram/commit/4676e5ae421ef12ae8e121eaf4b81301cbfec3a9))
* wake workers on local job exit ([#1380](https://github.com/ANT1OFF/gram/issues/1380)) ([a2b473a](https://github.com/ANT1OFF/gram/commit/a2b473a6a88125d2d9907687189e908241990447))


### Bug Fixes

* **agents:** treat empty Antigravity mcp_config.json as absent ([#1381](https://github.com/ANT1OFF/gram/issues/1381)) ([4da8b4d](https://github.com/ANT1OFF/gram/commit/4da8b4dc25477a1c12f08dc660fbbbf104c9553e))
* keep questions.md within its cap as a bounded view of the question store ([#1368](https://github.com/ANT1OFF/gram/issues/1368)) ([b4a69d2](https://github.com/ANT1OFF/gram/commit/b4a69d25550ad8a2c32cce2c7b9306b3fdc44774))
* name Antigravity's Claude models and agent teams in the model picker ([#1365](https://github.com/ANT1OFF/gram/issues/1365)) ([4de55be](https://github.com/ANT1OFF/gram/commit/4de55be92cde195be26b6d48eaf5d1c949154b7c))
* pause and resume Antigravity turns by subscription pool ([#1378](https://github.com/ANT1OFF/gram/issues/1378)) ([3b86741](https://github.com/ANT1OFF/gram/commit/3b8674192ee39883069d986a21b313b83ee66186))
* read Antigravity saved output through a thread-bound tool ([#1366](https://github.com/ANT1OFF/gram/issues/1366)) ([db1cbd6](https://github.com/ANT1OFF/gram/commit/db1cbd665f64f61214f84ae9408670f614ce3dc8))
* skip local approval cards in Bypass for Antigravity and Grok ([#1364](https://github.com/ANT1OFF/gram/issues/1364)) ([ac9af7e](https://github.com/ANT1OFF/gram/commit/ac9af7e3f0130d9870cbf53d1176c66a73f330fc))
* use the normal agy sign-in for Antigravity threads on Linux ([#1379](https://github.com/ANT1OFF/gram/issues/1379)) ([a4d5670](https://github.com/ANT1OFF/gram/commit/a4d5670c8a1aef13caeb779a043eb52bf2e46c3a))
* **web:** keep More options open while typing a path on /new ([#1376](https://github.com/ANT1OFF/gram/issues/1376)) ([a326c54](https://github.com/ANT1OFF/gram/commit/a326c549274554a3004ec2ba95d3ec19268ee95c))


### Performance Improvements

* batch orchestration ledger reads across workers ([#1373](https://github.com/ANT1OFF/gram/issues/1373)) ([22dd357](https://github.com/ANT1OFF/gram/commit/22dd3575584b706430717dac0344191d0bed13bc))
* hydrate thread metadata in one RPC and coalesce git probes ([#1382](https://github.com/ANT1OFF/gram/issues/1382)) ([b39b650](https://github.com/ANT1OFF/gram/commit/b39b6505df2ffbb86a593de556671f9e8382c568))
* reuse usage projections and bound scoped FTS scans ([#1374](https://github.com/ANT1OFF/gram/issues/1374)) ([81efd61](https://github.com/ANT1OFF/gram/commit/81efd6124a1c798d2248f3d7e2932ef5fea6e7a3))
* **web:** isolate streaming transcript renders and incremental derivations ([#1369](https://github.com/ANT1OFF/gram/issues/1369)) ([0cd7704](https://github.com/ANT1OFF/gram/commit/0cd7704cea1674e3835b4b1c9b265f960e3f1631))
* **web:** narrow sidebar/Board subscriptions and virtualize ⌘J workers ([#1371](https://github.com/ANT1OFF/gram/issues/1371)) ([98f373c](https://github.com/ANT1OFF/gram/commit/98f373cf515366091d684377ade97e8918485945))
* **web:** trim first-paint bundle and stop off-route preload storm ([#1372](https://github.com/ANT1OFF/gram/issues/1372)) ([e5e20df](https://github.com/ANT1OFF/gram/commit/e5e20dfa5b48d932feca70cf04eaec062c3f3b65))

## [1.59.0](https://github.com/ANT1OFF/gram/compare/v1.58.0...v1.59.0) (2026-12-13)


### Features

* let workspaces queue worker-created pull requests when ready ([#1359](https://github.com/ANT1OFF/gram/issues/1359)) ([636332d](https://github.com/ANT1OFF/gram/commit/636332d23829a0ea4db831ef4ed7594c317e6ff6))


### Bug Fixes

* report late automatic merges and refresh withdrawn board entries ([#1361](https://github.com/ANT1OFF/gram/issues/1361)) ([56ae8a8](https://github.com/ANT1OFF/gram/commit/56ae8a8ade6a8be52383a78c489ffab9957258be))

## [1.58.0](https://github.com/ANT1OFF/gram/compare/v1.57.0...v1.58.0) (2026-12-13)


### Features

* record pull request creation for delegated workers ([#1357](https://github.com/ANT1OFF/gram/issues/1357)) ([7b7ea21](https://github.com/ANT1OFF/gram/commit/7b7ea218314878a688748c62a54ccba5c112a2c5))

## [1.57.0](https://github.com/ANT1OFF/gram/compare/v1.56.0...v1.57.0) (2026-12-13)


### Features

* authorize default merges by token, end stale launches for good, and report every late veto ([#1354](https://github.com/ANT1OFF/gram/issues/1354)) ([75a68a9](https://github.com/ANT1OFF/gram/commit/75a68a9de1b5e48addcac9ca9394288e29590008))
* keep every pull request merge decision in one durable record ([#1349](https://github.com/ANT1OFF/gram/issues/1349)) ([84afb6e](https://github.com/ANT1OFF/gram/commit/84afb6e6ee3507e6ef683701d88ffabd8bc63f71))


### Bug Fixes

* arm several PRs on one thread and flag green PRs nobody armed or held ([#1337](https://github.com/ANT1OFF/gram/issues/1337)) ([903144c](https://github.com/ANT1OFF/gram/commit/903144c32e61063081f0d633bb51eb9a169948eb))
* **copilot:** fail the runtime smoke test, not the server, when the runtime closes its input ([#1347](https://github.com/ANT1OFF/gram/issues/1347)) ([4890336](https://github.com/ANT1OFF/gram/commit/48903361a1b650e0fdd717ceaa211fd07c5ebf05))
* **deps:** take the advisory fixes inside existing ranges ([#1332](https://github.com/ANT1OFF/gram/issues/1332)) ([ed67724](https://github.com/ANT1OFF/gram/commit/ed67724d7f83237a8cd648ef0d95818fbf424d4e))
* isolate older merge writers and commit default grants with their intents ([#1355](https://github.com/ANT1OFF/gram/issues/1355)) ([b9a86f6](https://github.com/ANT1OFF/gram/commit/b9a86f62dce938569ba7dfd88f62c77a854570ca))
* keep merge card refusals at the decision boundary and thaw only over a standing record ([#1353](https://github.com/ANT1OFF/gram/issues/1353)) ([5fb5479](https://github.com/ANT1OFF/gram/commit/5fb5479384a9451f4e89f07132fefd0f074dd6f9))
* **machines:** a move that hands a branch over names the worker by its id in what it says of a branch left behind ([#1320](https://github.com/ANT1OFF/gram/issues/1320)) ([89e2c10](https://github.com/ANT1OFF/gram/commit/89e2c1004048dd24627d501ef0f3d531d71e7173))
* **shared:** tell a shared folder's limit once per folder, with a cooldown ([#1330](https://github.com/ANT1OFF/gram/issues/1330)) ([0420a5f](https://github.com/ANT1OFF/gram/commit/0420a5f0c9d8505968dba5bc57b77880223fb853))
* **web:** a Workers row reads the same whatever its PR count ([#1339](https://github.com/ANT1OFF/gram/issues/1339)) ([52a5e99](https://github.com/ANT1OFF/gram/commit/52a5e993e94da699747fddcd00f1011bf67a667a))

## [1.56.0](https://github.com/ANT1OFF/gram/compare/v1.55.0...v1.56.0) (2026-12-12)


### Features

* a worker that stops early with work open is sent on, not told to stop ([#1296](https://github.com/ANT1OFF/gram/issues/1296)) ([9101ae3](https://github.com/ANT1OFF/gram/commit/9101ae3808d91ed4c7ac4e93ad02fc74ddd0b3fa))
* **agents:** Gram's own Copilot runtime: the pinned SDK, Gram's home, and a runtime Gram holds ([#1298](https://github.com/ANT1OFF/gram/issues/1298)) ([8f9bd18](https://github.com/ANT1OFF/gram/commit/8f9bd18ea6b6cef25a58f323b174b3cb6759a4a2))
* **copilot:** Copilot's mode list without Auto, off the first paint ([#1306](https://github.com/ANT1OFF/gram/issues/1306)) ([aa4dea9](https://github.com/ANT1OFF/gram/commit/aa4dea9514fdf8dee502364e9da094167038413c))
* **copilot:** Copilot's questions and plans reach Gram's cards ([#1304](https://github.com/ANT1OFF/gram/issues/1304)) ([b000102](https://github.com/ANT1OFF/gram/commit/b000102cb11e52c012eee60c7da5c97d4d1dd862))
* **copilot:** list, preview and read back Copilot's past sessions ([#1305](https://github.com/ANT1OFF/gram/issues/1305)) ([cf3166b](https://github.com/ANT1OFF/gram/commit/cf3166b9d744de7ec5c06aba7fc3db3dc2ffaf9e))
* **copilot:** musl Linux gets Copilot's musl runtime, and an install check for every platform ([#1308](https://github.com/ANT1OFF/gram/issues/1308)) ([7a0ec44](https://github.com/ANT1OFF/gram/commit/7a0ec44e368b6ca2217cf985c5e93ad4d6eef5e4))
* **copilot:** offer GitHub Copilot for plain threads ([#1317](https://github.com/ANT1OFF/gram/issues/1317)) ([03670bb](https://github.com/ANT1OFF/gram/commit/03670bb45dbf37c5d16b37c38f23ec14c0433f1c))
* GitHub Copilot as an agent kind, with monthly quotas that say what they stop ([#1293](https://github.com/ANT1OFF/gram/issues/1293)) ([a7eecbe](https://github.com/ANT1OFF/gram/commit/a7eecbeb7245f0b831c03701b58d30d43168f872))
* GitHub Copilot's host and session on Gram's own runtime, registered but unreachable ([#1301](https://github.com/ANT1OFF/gram/issues/1301)) ([dd248fe](https://github.com/ANT1OFF/gram/commit/dd248fed48ce496fb8c60d904e63db6157ff2ce6))
* **machines:** a worker moved up names its pull request's branch where the provider takes one ([#1312](https://github.com/ANT1OFF/gram/issues/1312)) ([3789afc](https://github.com/ANT1OFF/gram/commit/3789afcc08207443f23b407cf12c53c140b140a7))
* **machines:** move_worker says before the move when a worker couldn't push its pull request from there ([#1294](https://github.com/ANT1OFF/gram/issues/1294)) ([44670bb](https://github.com/ANT1OFF/gram/commit/44670bb5bec0521bdd84e455954ab2eab05cffbc))
* **server:** fetch Copilot's pinned runtime through the person's own npm, verified before use ([#1300](https://github.com/ANT1OFF/gram/issues/1300)) ([8afcba1](https://github.com/ANT1OFF/gram/commit/8afcba14e561ace6c12d78aaf0bddf91aef971a0))
* sign in to GitHub Copilot from Gram's settings, kept in Gram's own Copilot home ([#1302](https://github.com/ANT1OFF/gram/issues/1302)) ([5b97636](https://github.com/ANT1OFF/gram/commit/5b976364568e2c2736bc7163702f2ed57e346e3c))
* support GPT-6.3 Astra with Codex 0.177.3 ([#1319](https://github.com/ANT1OFF/gram/issues/1319)) ([713a709](https://github.com/ANT1OFF/gram/commit/713a709717170dea1b935ff8126e1e5fc2cbf5d7))
* **usage:** Copilot's monthly chat and premium quotas in the meter and on Settings → Usage ([#1303](https://github.com/ANT1OFF/gram/issues/1303)) ([17aff92](https://github.com/ANT1OFF/gram/commit/17aff92cd889a6649569ef0e90250d68c35fa779))


### Bug Fixes

* an embedding app's tool card stays in view; mock threads carry tool calls ([#1291](https://github.com/ANT1OFF/gram/issues/1291)) ([63dc198](https://github.com/ANT1OFF/gram/commit/63dc19850dce6253d7710dc3e3041362db1c3130))
* **copilot:** keep the person's gh login from Copilot's runtime ([#1309](https://github.com/ANT1OFF/gram/issues/1309)) ([030674d](https://github.com/ANT1OFF/gram/commit/030674d73aa216382644f3a9638c303d4a78edd2))
* **server:** a full worker allowance names what frees it, and releases reach the server ([#1297](https://github.com/ANT1OFF/gram/issues/1297)) ([82e1a0a](https://github.com/ANT1OFF/gram/commit/82e1a0a4b0b8a6f4b42bf0acd590449f46bad01b))
* **web:** close the phone menu when you pick the current page ([#1318](https://github.com/ANT1OFF/gram/issues/1318)) ([1b7beda](https://github.com/ANT1OFF/gram/commit/1b7beda0a2d66fbfc76faa4ede9a74db4b449e50))

## [1.55.0](https://github.com/ANT1OFF/gram/compare/v1.54.0...v1.55.0) (2026-12-09)


### Features

* a done report filed with a newer message unread reads as such, not plain done ([#1281](https://github.com/ANT1OFF/gram/issues/1281)) ([2eabf2b](https://github.com/ANT1OFF/gram/commit/2eabf2b7d1ab3b74a1c3b1f7bcd25993b72437cb))
* a restart's continuation names what the cut-off turn did outwardly ([#1280](https://github.com/ANT1OFF/gram/issues/1280)) ([ff89d65](https://github.com/ANT1OFF/gram/commit/ff89d65d8265babf34189d781308862956a4e22d))
* a worker machine's start names the repositories it is started for ([#1283](https://github.com/ANT1OFF/gram/issues/1283)) ([d9546c0](https://github.com/ANT1OFF/gram/commit/d9546c0be24ecf7e8b79d80917642c74b3c7a57f))
* Grok Build and OpenCode run as workers at Full autonomy ([#1285](https://github.com/ANT1OFF/gram/issues/1285)) ([7f06554](https://github.com/ANT1OFF/gram/commit/7f065541fcbdc7c72e9a0b40657396a78cdfd8a5))


### Bug Fixes

* a quit keeps the hosted sign-in, and signed out is not offline ([#1289](https://github.com/ANT1OFF/gram/issues/1289)) ([173f4d5](https://github.com/ANT1OFF/gram/commit/173f4d591274aba876b91da8f459e90ff8846d1d))
* an OpenCode worker's connector refusal comes up front, with words that fit any list ([#1286](https://github.com/ANT1OFF/gram/issues/1286)) ([a56c3f9](https://github.com/ANT1OFF/gram/commit/a56c3f975dec8ed5bbcbfe8fd1ab8b2c147e5885))
* the server's own call places a thread on a host started for a run ([#1287](https://github.com/ANT1OFF/gram/issues/1287)) ([390163e](https://github.com/ANT1OFF/gram/commit/390163e08f7acadd6a7c76cd1efc6757aa5f4cd1))

## [1.54.0](https://github.com/ANT1OFF/gram/compare/v1.53.1...v1.54.0) (2026-12-06)


### Features

* **theme:** paper and ink palettes ([#1277](https://github.com/ANT1OFF/gram/issues/1277)) ([7a9cdec](https://github.com/ANT1OFF/gram/commit/7a9cdecf6de6c16ec6180886beb7b08978bb23a6))


### Bug Fixes

* machines set aside no longer fill the provisioned-host bound ([#1279](https://github.com/ANT1OFF/gram/issues/1279)) ([6d09884](https://github.com/ANT1OFF/gram/commit/6d0988444d64b0ed47eebb9caa626c646645d2ed))

## [1.53.1](https://github.com/ANT1OFF/gram/compare/v1.53.0...v1.53.1) (2026-12-06)


### Bug Fixes

* move_worker reaches its machines in the desktop app, and starts none for a move that can't happen ([#1275](https://github.com/ANT1OFF/gram/issues/1275)) ([1f4773f](https://github.com/ANT1OFF/gram/commit/1f4773f8926507f8c320d41b88a567f298b1ca7c))
* the owned-home reset runs in the packaged app, and its failure refuses only that agent ([#1274](https://github.com/ANT1OFF/gram/issues/1274)) ([356fd12](https://github.com/ANT1OFF/gram/commit/356fd12551e21ef9cc3dd43c269a882d1720af85))

## [1.53.0](https://github.com/ANT1OFF/gram/compare/v1.52.0...v1.53.0) (2026-12-05)


### Features

* admit Antigravity as a worker at Full autonomy ([#1269](https://github.com/ANT1OFF/gram/issues/1269)) ([3dde13f](https://github.com/ANT1OFF/gram/commit/3dde13f91c09930b657042d0366fdc8ff760ff46))
* Antigravity, Grok Build and OpenCode in the launch checks, default discovery and Re-check ([#1266](https://github.com/ANT1OFF/gram/issues/1266)) ([9127dda](https://github.com/ANT1OFF/gram/commit/9127ddaa56273abf7c1dbec4ab0c63c7c73e2b74))
* Usage counts Antigravity's, Grok Build's and OpenCode's tokens under their own names ([#1267](https://github.com/ANT1OFF/gram/issues/1267)) ([0fa51ae](https://github.com/ANT1OFF/gram/commit/0fa51ae7b10af7d7a325fedab02ee1b533d50a34))
* **web:** Antigravity's own MCP servers in Settings → Connectors ([#1262](https://github.com/ANT1OFF/gram/issues/1262)) ([51d4133](https://github.com/ANT1OFF/gram/commit/51d4133fe9bd439c8ff653d6526de4640d1e6ccf))
* **web:** gradient palettes, surface looks and a live surface tuner ([#1271](https://github.com/ANT1OFF/gram/issues/1271)) ([85dacf5](https://github.com/ANT1OFF/gram/commit/85dacf581242f58889c8fce75c35119956cb118d))


### Bug Fixes

* a started thread can move to Antigravity, Grok Build or OpenCode ([#1260](https://github.com/ANT1OFF/gram/issues/1260)) ([971fbb5](https://github.com/ANT1OFF/gram/commit/971fbb5ea8441f31d401766ef602791c4670bba9))
* Antigravity sessions start from Gram's config alone, and adoption weighs the decision hook ([#1270](https://github.com/ANT1OFF/gram/issues/1270)) ([129fa3e](https://github.com/ANT1OFF/gram/commit/129fa3e17b62fb8dfffc62e696492b82a3a6e65d))
* explain ACP orchestration refusals under the outward gate ([#1265](https://github.com/ANT1OFF/gram/issues/1265)) ([b0ce7d9](https://github.com/ANT1OFF/gram/commit/b0ce7d9dd7f34d27cb389fad472f58c27e8fcc64))
* Grok Build sessions start from Gram's config alone, and its agent can't change Gram's home for it ([#1272](https://github.com/ANT1OFF/gram/issues/1272)) ([9b69849](https://github.com/ANT1OFF/gram/commit/9b698496280654b3d6dd79b5ff5788ba9ca12966))
* keep Antigravity and Grok Build workers out of gated sessions at every open ([#1268](https://github.com/ANT1OFF/gram/issues/1268)) ([38b4b7f](https://github.com/ANT1OFF/gram/commit/38b4b7ffd767cbd58aec42554d43859f1a4e200c))
* name Antigravity where Gram already treats it like Claude Code and Codex ([#1263](https://github.com/ANT1OFF/gram/issues/1263)) ([50b8596](https://github.com/ANT1OFF/gram/commit/50b8596fd6bc7c5f47dc681da931e813ffee3720))
* use the placed worker agent’s own models and browser consent ([#1264](https://github.com/ANT1OFF/gram/issues/1264)) ([58ac898](https://github.com/ANT1OFF/gram/commit/58ac898048fb7add3d27940e881f8a27bd36bc00))
* **web:** draw Antigravity's mark as Google's arch, in its colours ([#1259](https://github.com/ANT1OFF/gram/issues/1259)) ([eea0adb](https://github.com/ANT1OFF/gram/commit/eea0adb411556ba4a57bcfd2f5332ff086234eee))

## [1.52.0](https://github.com/ANT1OFF/gram/compare/v1.51.0...v1.52.0) (2026-12-04)


### Features

* a list of MCP servers Gram gives every agent, delivered to Antigravity and Grok ([#1226](https://github.com/ANT1OFF/gram/issues/1226)) ([c59e7c8](https://github.com/ANT1OFF/gram/commit/c59e7c880e7d0d66e0bf0becf5eba4a77c4ec912))
* **acp:** an agent's form is answered only by a person's own action ([#1243](https://github.com/ANT1OFF/gram/issues/1243)) ([1a617fd](https://github.com/ANT1OFF/gram/commit/1a617fdb9cf3f4d7aa2e45a6ab2c30b44ecec4a9))
* **acp:** show ACP plans and notices, send instructions as the standard system prompt, end cleanly ([#1220](https://github.com/ANT1OFF/gram/issues/1220)) ([074882b](https://github.com/ANT1OFF/gram/commit/074882bf9e8a18bb44b3187c67c6ae7258f0cf86))
* **acp:** the thread's mode is the only one Gram goes by ([#1223](https://github.com/ANT1OFF/gram/issues/1223)) ([93ecba5](https://github.com/ANT1OFF/gram/commit/93ecba502c029ed1a2e9fc93afbe195a4e9b5fd0))
* Claude Code, Codex and OpenCode get the shared MCP servers ([#1227](https://github.com/ANT1OFF/gram/issues/1227)) ([e7d531d](https://github.com/ANT1OFF/gram/commit/e7d531d403ba6ef100e4012e316751c3043f233e))
* **server:** a shared http server with a key is reached through Gram's loopback proxy, so no agent holds the key ([#1250](https://github.com/ANT1OFF/gram/issues/1250)) ([10edd2e](https://github.com/ANT1OFF/gram/commit/10edd2e5f4870c235a60b22e31f9e27773a612ba))
* **server:** a shared stdio server's env values are kept in the vault and given only to the confirmed server they were entered for ([#1248](https://github.com/ANT1OFF/gram/issues/1248)) ([ed3ac3d](https://github.com/ANT1OFF/gram/commit/ed3ac3dc180291d94abe823dd5b34e4f0b51c2c8))
* **server:** one OAuth sign-in to a shared MCP server works in every agent, through Gram's proxy ([#1254](https://github.com/ANT1OFF/gram/issues/1254)) ([e9f9f36](https://github.com/ANT1OFF/gram/commit/e9f9f3667511e311bd6c5a8701c1a115fcb425be))
* **theme:** gradient backgrounds, your own gradient and chart colours ([#1205](https://github.com/ANT1OFF/gram/issues/1205)) ([65ccb08](https://github.com/ANT1OFF/gram/commit/65ccb08c54d5387f35c88495d3ac2c38da312381))
* **web:** a tighter turn rail whose ticks grow toward the pointer ([#1224](https://github.com/ANT1OFF/gram/issues/1224)) ([7ffd58a](https://github.com/ANT1OFF/gram/commit/7ffd58a4caafd3c9bcf9e08acfb4fdc58f6fbaea))
* **web:** add a key or sign in to a shared MCP server on its row in Settings → Connectors ([#1255](https://github.com/ANT1OFF/gram/issues/1255)) ([8671bad](https://github.com/ANT1OFF/gram/commit/8671bad40c4c26107ed330c45506021af28134cd))
* **web:** an embedding app can put a notice of its own above one thread ([#1257](https://github.com/ANT1OFF/gram/issues/1257)) ([544caf4](https://github.com/ANT1OFF/gram/commit/544caf4725073d534a583882aea80e784b4b3c84))
* **web:** compact Repositories and Project scripts on a workspace's settings ([#1221](https://github.com/ANT1OFF/gram/issues/1221)) ([e7573d7](https://github.com/ANT1OFF/gram/commit/e7573d772eb1d18375307eb6bfda0291f7b1c63f))
* **web:** Settings → Connectors adds a server for every agent from a paste ([#1241](https://github.com/ANT1OFF/gram/issues/1241)) ([cf5668e](https://github.com/ANT1OFF/gram/commit/cf5668e36f0ddd7481b3e1025c6a8a95c0dafde1))


### Bug Fixes

* **acp:** an agent's form opens its card from every ask surface, and look-alikes are caught ([#1253](https://github.com/ANT1OFF/gram/issues/1253)) ([caab36e](https://github.com/ANT1OFF/gram/commit/caab36ee6cb2d2b5cbd7e45182886a499181aaf5))
* **codex:** show a provider safety refusal as a refusal, not a dead thread ([#1228](https://github.com/ANT1OFF/gram/issues/1228)) ([59b6eab](https://github.com/ANT1OFF/gram/commit/59b6eab6fcdc6bb115b479772003763d5fb10246))
* **server:** a shared MCP server is delivered only while it passes the save checks ([#1242](https://github.com/ANT1OFF/gram/issues/1242)) ([2eb2b77](https://github.com/ANT1OFF/gram/commit/2eb2b7746d70af71c31718873f5de38f717a1877))
* **server:** retry the app-tools handshake when a hosted machine's route to Gram drops ([#1229](https://github.com/ANT1OFF/gram/issues/1229)) ([ffebcd4](https://github.com/ANT1OFF/gram/commit/ffebcd422361505e604819e02769e62194ab398a))
* **server:** try a hosted session's start once more after its machine dials in again ([#1230](https://github.com/ANT1OFF/gram/issues/1230)) ([cb1be10](https://github.com/ANT1OFF/gram/commit/cb1be10caeb335263f879850ac423a61648a243c))
* **web:** a changed row says its keys are forgotten at the next save, and a typed secret stays out of the markup ([#1256](https://github.com/ANT1OFF/gram/issues/1256)) ([07793dd](https://github.com/ANT1OFF/gram/commit/07793dd14d8030c47273e4d0eb069b5978d9f5a3))
* **web:** an outgoing tab panel takes no room while it ends ([#1232](https://github.com/ANT1OFF/gram/issues/1232)) ([22d9770](https://github.com/ANT1OFF/gram/commit/22d9770e1aa9ba5f04fd74505b4e9d917b69fe62))
* **web:** nextFrame runs its callback once, not at the frame and again at the fallback ([#1237](https://github.com/ANT1OFF/gram/issues/1237)) ([74dcc88](https://github.com/ANT1OFF/gram/commit/74dcc88ca05fba5d5f1faaa7913d1592134ba770))
* **web:** show a lone worker by its title, not its feature's name too ([#1222](https://github.com/ANT1OFF/gram/issues/1222)) ([ff42d53](https://github.com/ANT1OFF/gram/commit/ff42d5371a0a2184603f142b36173d1475026e4a))


### Performance Improvements

* **web:** keep Settings' field kit out of first paint ([#1251](https://github.com/ANT1OFF/gram/issues/1251)) ([f5e8bff](https://github.com/ANT1OFF/gram/commit/f5e8bff61b4d0c053846960367c6e6ad5ad01835))
* **web:** keep the waiting tray and compaction marker out of first paint ([#1249](https://github.com/ANT1OFF/gram/issues/1249)) ([7a892c3](https://github.com/ANT1OFF/gram/commit/7a892c357ce4071b848b7e5f7918731adc4b4b65))
* **web:** load the review strip after first paint ([#1247](https://github.com/ANT1OFF/gram/issues/1247)) ([12e4865](https://github.com/ANT1OFF/gram/commit/12e486507121f5f6914aae7167df239f12e4497a))

## [1.51.0](https://github.com/ANT1OFF/gram/compare/v1.50.0...v1.51.0) (2026-12-03)


### Features

* a lazy copy past its cap turns the files asked for longest ago back into stand-ins ([#1217](https://github.com/ANT1OFF/gram/issues/1217)) ([128db5c](https://github.com/ANT1OFF/gram/commit/128db5c35661126b9cfa7132bfec0c54aa69a855))
* a machine's shared-folder copy knows stand-ins, and no round carries one ([#1211](https://github.com/ANT1OFF/gram/issues/1211)) ([9d3a71c](https://github.com/ANT1OFF/gram/commit/9d3a71c40aa27188564813cf8152a63ad3f3facd))
* a write over a stand-in is told to its writer and the orchestrator ([#1218](https://github.com/ANT1OFF/gram/issues/1218)) ([0ae25c4](https://github.com/ANT1OFF/gram/commit/0ae25c463c98d4ea3943754df24b5713d7e128dd))
* **composer:** drag a file from Files or the diff into the composer as a mention ([#1199](https://github.com/ANT1OFF/gram/issues/1199)) ([58740e1](https://github.com/ANT1OFF/gram/commit/58740e199bf6bbe89af169149fff74bdaa42962d))
* **composer:** note a passage of a reply, doc or file for the agent ([#1203](https://github.com/ANT1OFF/gram/issues/1203)) ([a2a94ff](https://github.com/ANT1OFF/gram/commit/a2a94ff98bed6961427425111a3bce083e172d96))
* count someone as present only on recent input, not window focus ([#1194](https://github.com/ANT1OFF/gram/issues/1194)) ([b366f8e](https://github.com/ANT1OFF/gram/commit/b366f8e6469e24cd9bf49ce9b0cb2d06dc954ecd))
* **embed:** an embedding app's pages and commands in the palette ([#1201](https://github.com/ANT1OFF/gram/issues/1201)) ([7ca777f](https://github.com/ANT1OFF/gram/commit/7ca777fd928e0807f9b8edaf495388bd77bad6ba))
* **kit:** pending feedback by how long an action takes ([#1204](https://github.com/ANT1OFF/gram/issues/1204)) ([f6a19e1](https://github.com/ANT1OFF/gram/commit/f6a19e14d41114de88a5231753665e7e06afa70c))
* lazy rounds for a machine that names shared-lazy, off by default ([#1212](https://github.com/ANT1OFF/gram/issues/1212)) ([8616e8b](https://github.com/ANT1OFF/gram/commit/8616e8b86cf81b85c27fe13da5cf7875169af668))
* **palette:** a miss offers the next step ([#1197](https://github.com/ANT1OFF/gram/issues/1197)) ([6a23427](https://github.com/ANT1OFF/gram/commit/6a2342748bea78aff8db51f207d16fe917681f29))
* **pr:** ask the agent to fix a failing check ([#1195](https://github.com/ANT1OFF/gram/issues/1195)) ([715ea51](https://github.com/ANT1OFF/gram/commit/715ea519ca765295c21424fe83b81df74a8a202e))
* shared_get brings shared-folder files and waits for unwritten ones, in place of shared_wait ([#1210](https://github.com/ANT1OFF/gram/issues/1210)) ([3688069](https://github.com/ANT1OFF/gram/commit/3688069f17d5128f49d40c456e8faf619bfe6dea))
* shared_get fetches on a lazy machine, and a moved stand-in is never a delete ([#1213](https://github.com/ANT1OFF/gram/issues/1213)) ([53917d0](https://github.com/ANT1OFF/gram/commit/53917d08206d3f48b5107c85ca4c157956f9b3df))
* shared_restore, shared_rm and shared_archive for the shared folder ([#1207](https://github.com/ANT1OFF/gram/issues/1207)) ([42a8ec4](https://github.com/ANT1OFF/gram/commit/42a8ec45b8c14dd25ded3d72cd18f2d68ab5bbea))
* **sidebar:** hold row order while the pointer is over the sidebar ([#1196](https://github.com/ANT1OFF/gram/issues/1196)) ([0dea283](https://github.com/ANT1OFF/gram/commit/0dea2837ba11827c63bbba076087663c216bc7fc))
* start a task from an issue, a PR or a branch ([#1198](https://github.com/ANT1OFF/gram/issues/1198)) ([82b27af](https://github.com/ANT1OFF/gram/commit/82b27af323f3fd86c3e51ab0247502eed9cb37f2))
* the shared folder's log is its listing, read by shared_ls and shared_history ([#1202](https://github.com/ANT1OFF/gram/issues/1202)) ([78bf848](https://github.com/ANT1OFF/gram/commit/78bf848a1ef8b6607840054ca70e9ebdffb1b263))
* the shared folder's stand-in format for files a machine doesn't hold ([#1209](https://github.com/ANT1OFF/gram/issues/1209)) ([5dbb36f](https://github.com/ANT1OFF/gram/commit/5dbb36fb7de77822509c6349837428e13517ede2))
* the shared-folder files a message names reach its thread's machine before it ([#1215](https://github.com/ANT1OFF/gram/issues/1215)) ([2751ebb](https://github.com/ANT1OFF/gram/commit/2751ebbd4ecfe0df3182e50e95446f9de8484e3e))


### Bug Fixes

* a placed shared-folder file can't be written through a leftover probe name or an open handle ([#1208](https://github.com/ANT1OFF/gram/issues/1208)) ([f869197](https://github.com/ANT1OFF/gram/commit/f869197a6c2c28e5a07c1fe39abd3f5c5db9d5a3))
* a PR chip across repositories stays one line, and a row's chips fold into "+N" when they don't fit ([#1206](https://github.com/ANT1OFF/gram/issues/1206)) ([ea7c34d](https://github.com/ANT1OFF/gram/commit/ea7c34dca5f2ec893131cf2647cb6a2cf3e05a50))
* a stand-in's removal is confirmed across restarts, so a move racing the first walk never deletes ([#1214](https://github.com/ANT1OFF/gram/issues/1214)) ([42550ce](https://github.com/ANT1OFF/gram/commit/42550ce6135c26147240786625fb848e06f16d3b))
* the shared folder's store of earlier versions makes its own room ([#1186](https://github.com/ANT1OFF/gram/issues/1186)) ([cb8155b](https://github.com/ANT1OFF/gram/commit/cb8155b3eb61978755d844e5dc2ae0b77ae2d2ca))

## [1.50.0](https://github.com/ANT1OFF/gram/compare/v1.49.0...v1.50.0) (2026-12-01)


### Features

* **orchestration:** compact idle workers that wait on a wake or monitor ([#1183](https://github.com/ANT1OFF/gram/issues/1183)) ([bce842f](https://github.com/ANT1OFF/gram/commit/bce842f7873e32e5534a6ffcafcdb06daa40e51e))

## [1.49.0](https://github.com/ANT1OFF/gram/compare/v1.48.0...v1.49.0) (2026-11-30)


### Features

* **embedding:** an idle worker host is asked paused, and its wake is measured ([#1180](https://github.com/ANT1OFF/gram/issues/1180)) ([969bc54](https://github.com/ANT1OFF/gram/commit/969bc542b9d9fee0b6c1d72757f67e5a2cd37c5f))


### Bug Fixes

* **machines:** dial again at once when the relay server closes as it stops ([#1178](https://github.com/ANT1OFF/gram/issues/1178)) ([d184f4f](https://github.com/ANT1OFF/gram/commit/d184f4f67b1af5ac7e4e7be48040e887d7d950cf))
* **machines:** time a cold wake to the first turn of work that waited on it ([#1177](https://github.com/ANT1OFF/gram/issues/1177)) ([e934006](https://github.com/ANT1OFF/gram/commit/e93400605976e5e5ce5917ae3dbdb97ea68a17d5))

## [1.48.0](https://github.com/ANT1OFF/gram/compare/v1.47.0...v1.48.0) (2026-11-30)


### Features

* **device:** a hosted workspace opens in the main window's pane ([#1172](https://github.com/ANT1OFF/gram/issues/1172)) ([0a2503c](https://github.com/ANT1OFF/gram/commit/0a2503c207ba8baa1182b56db12c8c012f83b99f))
* **embed:** a pane presentation without the app's own sidebar and title bar ([#1171](https://github.com/ANT1OFF/gram/issues/1171)) ([77be92a](https://github.com/ANT1OFF/gram/commit/77be92a60e55e58043e8920b86937b86291a8940))
* hosted worker machines tell their provider when a turn runs ([#1166](https://github.com/ANT1OFF/gram/issues/1166)) ([073faa6](https://github.com/ANT1OFF/gram/commit/073faa63d8ee9f1765278fa85ebd071810fce9b5))
* **machines:** a worker moved up from this computer keeps its one branch ([#1169](https://github.com/ANT1OFF/gram/issues/1169)) ([7c5ac27](https://github.com/ANT1OFF/gram/commit/7c5ac2767785aa0f3dfcc35e0a56df25a4f79845))
* **machines:** move a worker to another machine with its work and its conversation ([#1150](https://github.com/ANT1OFF/gram/issues/1150)) ([e24b6aa](https://github.com/ANT1OFF/gram/commit/e24b6aab0a9072cc7e89a985503d9a409c8b4250))
* **machines:** move a worker to or from this computer ([#1168](https://github.com/ANT1OFF/gram/issues/1168)) ([ffec589](https://github.com/ANT1OFF/gram/commit/ffec5895c7bd539b61958213dd3d536fdc85a069))
* report worker machine memory kills ([#1147](https://github.com/ANT1OFF/gram/issues/1147)) ([e04f520](https://github.com/ANT1OFF/gram/commit/e04f520cafa11c99b423185e3140aeb79f09f09c))
* **shared:** a numbered log of changes, and earlier versions kept by hash ([#1140](https://github.com/ANT1OFF/gram/issues/1140)) ([f18814b](https://github.com/ANT1OFF/gram/commit/f18814b956c58fb3eff3511262515c88b2006040))
* tell the orchestrator of a worker idle with open work ([#1163](https://github.com/ANT1OFF/gram/issues/1163)) ([6e32b12](https://github.com/ANT1OFF/gram/commit/6e32b120f62b8cb4d8e5df610f7f95f1dc78bda9))
* the orchestrator reruns a worker's failed CI jobs ([#1161](https://github.com/ANT1OFF/gram/issues/1161)) ([db727f3](https://github.com/ANT1OFF/gram/commit/db727f3044924f67f83cf60fb0e9496af6cdbd79))
* the user's Done or Dismiss on Waiting on you wakes the thread that raised it ([#1162](https://github.com/ANT1OFF/gram/issues/1162)) ([de605ef](https://github.com/ANT1OFF/gram/commit/de605effce63413f5b183429ec921400a139355a))


### Bug Fixes

* a charter save finishes though the window closes while it waits ([#1175](https://github.com/ANT1OFF/gram/issues/1175)) ([6f21f0e](https://github.com/ANT1OFF/gram/commit/6f21f0e054efa00cd0145b9603c31d56e284dcee))
* a multi-repo worker's PR pane names each repository once ([#1155](https://github.com/ANT1OFF/gram/issues/1155)) ([e47296a](https://github.com/ANT1OFF/gram/commit/e47296a99dae2f2ff4e6bc58eff4ddc189852d30))
* a restart's resume keeps the same budget and card hold as a machine restart's ([#1165](https://github.com/ANT1OFF/gram/issues/1165)) ([72fb402](https://github.com/ANT1OFF/gram/commit/72fb4024839d7b081a1d9fa60cd0f8511b315a42))
* an armed merge from another machine diffs its lanes in this machine's clone ([#1174](https://github.com/ANT1OFF/gram/issues/1174)) ([f9fc47e](https://github.com/ANT1OFF/gram/commit/f9fc47edc40030ca671103c498be98f6f98cbd74))
* an update's brief relaunch no longer hides the workers it cut from the next boot ([#1160](https://github.com/ANT1OFF/gram/issues/1160)) ([14ed537](https://github.com/ANT1OFF/gram/commit/14ed537d0326ba7c6b4527afb7427c771f7bc547))
* archive_thread holds a thread with a pending wake ([#1157](https://github.com/ANT1OFF/gram/issues/1157)) ([74148b1](https://github.com/ANT1OFF/gram/commit/74148b130055fbf081fdb6bf7fda14a5eb8f3ec7))
* **machines:** a moved worker's source machine is woken, not taken as lost; a second move owes on ([#1167](https://github.com/ANT1OFF/gram/issues/1167)) ([952e2d6](https://github.com/ANT1OFF/gram/commit/952e2d6c2220c789f3523f0b28104123818b8efd))
* send_message says when its message waits behind the user's card ([#1158](https://github.com/ANT1OFF/gram/issues/1158)) ([1538e33](https://github.com/ANT1OFF/gram/commit/1538e33d3f4741acb459017379d03d7f30f26f0b))


### Performance Improvements

* **web:** keep host-only and server-only contracts out of the first paint ([#1156](https://github.com/ANT1OFF/gram/issues/1156)) ([4dd1697](https://github.com/ANT1OFF/gram/commit/4dd1697b0d1625784b4d9ef280538920d683575b))

## [1.47.0](https://github.com/ANT1OFF/gram/compare/v1.46.0...v1.47.0) (2026-11-29)


### Features

* dedicated worker machines, and a person sees and picks only the packing their organisation allows ([#1154](https://github.com/ANT1OFF/gram/issues/1154)) ([9b47186](https://github.com/ANT1OFF/gram/commit/9b47186feb59f9ed992e3742f05f03b355d5de3a))
* **device:** a hosted server's site opens signed in as the app is, held to what a window may do ([#1134](https://github.com/ANT1OFF/gram/issues/1134)) ([e4719d4](https://github.com/ANT1OFF/gram/commit/e4719d4480df7cdf9d13b87ecd1cf1a24a0f8580))
* dictation on with the model fetched on first use, new workspaces start with built features, hosted features out of experimental, keep-running asked on first run ([#1124](https://github.com/ANT1OFF/gram/issues/1124)) ([9343cd3](https://github.com/ANT1OFF/gram/commit/9343cd306741b82c18858f024badb66e3b9f0ad2))
* **embedding:** the host's message can claim a conversation for the thread it is sent to ([#1141](https://github.com/ANT1OFF/gram/issues/1141)) ([0c6d8f3](https://github.com/ANT1OFF/gram/commit/0c6d8f38070c11f805ac1a7b1961bfb20a6070c1))
* explain provider-reported worker restarts ([#1152](https://github.com/ANT1OFF/gram/issues/1152)) ([280712b](https://github.com/ANT1OFF/gram/commit/280712b870657bc9b0b051abef62df96d80e50b9))
* **orchestration:** heavy steps take turns on a shared machine ([#1145](https://github.com/ANT1OFF/gram/issues/1145)) ([585a7d7](https://github.com/ANT1OFF/gram/commit/585a7d737eb6afe71d9a2e353dc4affa5ec7871b))
* **server:** a shared spawn its machine has no headroom for goes on a new machine, once ([#1149](https://github.com/ANT1OFF/gram/issues/1149)) ([4edab6f](https://github.com/ANT1OFF/gram/commit/4edab6f12014cc24491c58dbd6731b49777d7347))
* **server:** worker_machines shows a machine's use and pressure, and drops stopped empty machines ([#1144](https://github.com/ANT1OFF/gram/issues/1144)) ([c424232](https://github.com/ANT1OFF/gram/commit/c424232be06a4698e1ad05c648e44ad15ec21467))
* **shared:** a session knows the state of its copy, and a report waits for its files ([#1135](https://github.com/ANT1OFF/gram/issues/1135)) ([d2fd11c](https://github.com/ANT1OFF/gram/commit/d2fd11cf438fd98db6752dfa32fd3e4ddc802629))
* **shared:** limits speak up, credential-shaped names are held, gone machines' records are dropped ([#1133](https://github.com/ANT1OFF/gram/issues/1133)) ([97c619c](https://github.com/ANT1OFF/gram/commit/97c619c90dbe9053d2a4043ba2b1e6de57b2592b))
* **shared:** short sync rounds that send the machine's own files first ([#1132](https://github.com/ANT1OFF/gram/issues/1132)) ([1d31e0f](https://github.com/ANT1OFF/gram/commit/1d31e0f470b3716fb98dd04112d598c13da05e2e))
* the PR tools work on every PR a thread follows, main or extra ([#1138](https://github.com/ANT1OFF/gram/issues/1138)) ([a8dd396](https://github.com/ANT1OFF/gram/commit/a8dd39639808b38a9da7dec896beb1fc2fcd85cd))


### Bug Fixes

* a usage-limit hold ends when it no longer applies ([#1153](https://github.com/ANT1OFF/gram/issues/1153)) ([6d447ac](https://github.com/ANT1OFF/gram/commit/6d447ac8e41c854e42bff0908f5f8d6d60e081df))
* continue a worker after its agent CLI is killed ([#1142](https://github.com/ANT1OFF/gram/issues/1142)) ([136ebd7](https://github.com/ANT1OFF/gram/commit/136ebd7be9bb67db54b308ccf3dffb4f51addf16))
* continue a worker when its disk reconnects late ([#1143](https://github.com/ANT1OFF/gram/issues/1143)) ([f65ad2e](https://github.com/ANT1OFF/gram/commit/f65ad2e9b923d448734adf7d7041d78cc26c98f0))
* **embedding:** release idle conversations when a thread reaches its limit ([#1151](https://github.com/ANT1OFF/gram/issues/1151)) ([bb75c29](https://github.com/ANT1OFF/gram/commit/bb75c295c728409f6035c527b13460715f3a2ef2))
* **server:** a window's sign-in leaves a workspace that exists, its orchestrator's model and kept permission rules alone ([#1137](https://github.com/ANT1OFF/gram/issues/1137)) ([5cfe8de](https://github.com/ANT1OFF/gram/commit/5cfe8de15be689c063442a80c655096c031dd065))
* **server:** worker_machines' description fits the worker's prompt budget again ([#1148](https://github.com/ANT1OFF/gram/issues/1148)) ([ce00692](https://github.com/ANT1OFF/gram/commit/ce00692f3a332a2e38dfeab7e3896c897f4ba5c4))


### Performance Improvements

* **shared:** cheaper sync rounds: a running byte count, hashes kept across restarts, copies side by side ([#1139](https://github.com/ANT1OFF/gram/issues/1139)) ([2ae178c](https://github.com/ANT1OFF/gram/commit/2ae178cc8d589d01efef9ac018da40fc18fbdecf))

## [1.46.0](https://github.com/ANT1OFF/gram/compare/v1.45.0...v1.46.0) (2026-11-29)


### Features

* a desktop signed in to a hosted server sends it what waits on you, and only that ([#1106](https://github.com/ANT1OFF/gram/issues/1106)) ([3a3a653](https://github.com/ANT1OFF/gram/commit/3a3a653024de09c5cf3d27749c1ce746b6d18e91))
* a hosted server's workspaces sit in the sidebar beside this computer's ([#1125](https://github.com/ANT1OFF/gram/issues/1125)) ([fe1deaa](https://github.com/ANT1OFF/gram/commit/fe1deaa6afc1e018bc2100cb40625022f0509ecb))
* a question carries refs the user opens with one click, wherever the file lives ([#1094](https://github.com/ANT1OFF/gram/issues/1094)) ([ef62a45](https://github.com/ANT1OFF/gram/commit/ef62a4542d26b13c4e905679656b23c72d9064e1))
* a thread across repos shows each repo's PR, files and chip ([#1126](https://github.com/ANT1OFF/gram/issues/1126)) ([8298e92](https://github.com/ANT1OFF/gram/commit/8298e927ca53c12486e0aec5aeb9b83f94296753))
* a thread's other repos bring their own rules into its session ([#1114](https://github.com/ANT1OFF/gram/issues/1114)) ([5d89fb2](https://github.com/ANT1OFF/gram/commit/5d89fb2e82cb25dcdcaaed0b5ad39d38ad55fb70))
* digests wake the orchestrator only for what it must act on ([#1097](https://github.com/ANT1OFF/gram/issues/1097)) ([8833a47](https://github.com/ANT1OFF/gram/commit/8833a470f19a3aa70618336a29bc6d972f1abd5d))
* **embed:** an embedding app can carry a thread's messages itself ([#1112](https://github.com/ANT1OFF/gram/issues/1112)) ([825dd12](https://github.com/ANT1OFF/gram/commit/825dd1215f27edb3e3e9016e5de6e30d535aa9c6))
* **embed:** an embedding app can carry a thread's stops, fresh sessions and resumes ([#1123](https://github.com/ANT1OFF/gram/issues/1123)) ([f9c326b](https://github.com/ANT1OFF/gram/commit/f9c326b8d8dd5cb530cf9054c8a3b5df49cdccec))
* **embed:** the agent reads who wrote a message an embedding host sent for a named person ([#1118](https://github.com/ANT1OFF/gram/issues/1118)) ([509e2fc](https://github.com/ANT1OFF/gram/commit/509e2fc17f5ca1ed8dbb8d47989afb092145fb23))
* full auto merges any PR the workspace's own account or a bot opened ([#1107](https://github.com/ANT1OFF/gram/issues/1107)) ([3bf5c12](https://github.com/ANT1OFF/gram/commit/3bf5c12f8287dc10c8d04d1b790ca3f724df3d7b))
* GRAM_MERGE_UNAVAILABLE, for a deployment that can't merge; and round-2 prompt fixes ([#1095](https://github.com/ANT1OFF/gram/issues/1095)) ([4c4d64c](https://github.com/ANT1OFF/gram/commit/4c4d64c8e50936244a8c29ed4364602559ad0d00))
* the event sink sends Waiting on you as asks, answerable through asks/answer ([#1105](https://github.com/ANT1OFF/gram/issues/1105)) ([f948a64](https://github.com/ANT1OFF/gram/commit/f948a64f4c5d45f4422dd9a9160f525be0820c76))
* wake a stopped server to compact before its cache expires, and report context and cache expiry ([#1130](https://github.com/ANT1OFF/gram/issues/1130)) ([85b6395](https://github.com/ANT1OFF/gram/commit/85b6395d0612456f0e239b811009a4ffcc6e1ef1))


### Bug Fixes

* a give-back on a shared machine that still holds a larger size says so, not that it grew ([#1131](https://github.com/ANT1OFF/gram/issues/1131)) ([d2a6ea2](https://github.com/ANT1OFF/gram/commit/d2a6ea2fd0d7350032ba08e02984a62eac81913c))
* a PR's checks count only the latest run of each workflow on its head ([#1082](https://github.com/ANT1OFF/gram/issues/1082)) ([359af9b](https://github.com/ANT1OFF/gram/commit/359af9b19b32d3e2663cea2c0f6eb4a892344465))
* a worker's machine offline more than a day leaves the machine lists ([#1115](https://github.com/ANT1OFF/gram/issues/1115)) ([ebfaa13](https://github.com/ANT1OFF/gram/commit/ebfaa13b48f171ccea9a23f84adfb8f3f951af92))
* an interrupted or stopped tool call no longer reads as the user refusing it ([#1085](https://github.com/ANT1OFF/gram/issues/1085)) ([6c02a2e](https://github.com/ANT1OFF/gram/commit/6c02a2e13e740c3d52232d3d960ef0cd487852ab))
* an unreachable decision service no longer reads as a policy refusal ([#1091](https://github.com/ANT1OFF/gram/issues/1091)) ([70e7aef](https://github.com/ANT1OFF/gram/commit/70e7aef07bbc915f831d1eb61f62b6e66fc03676))
* babysit's ready notice no longer claims a clean merge state and all checks green ([#1092](https://github.com/ANT1OFF/gram/issues/1092)) ([ddefc3f](https://github.com/ANT1OFF/gram/commit/ddefc3f7aa3df9a9f609b5eb1d1643a0e0d5d4ec))
* count CI in worker verification reports and clarify runtime notices ([#1111](https://github.com/ANT1OFF/gram/issues/1111)) ([e8cbb8a](https://github.com/ANT1OFF/gram/commit/e8cbb8a15ee9f50ec569e9ee4c58c56671f780f4))
* digests point to whole reports, and ledger rows stop misleading ([#1090](https://github.com/ANT1OFF/gram/issues/1090)) ([9e291f0](https://github.com/ANT1OFF/gram/commit/9e291f0517a68018fde7c49499a18b1a0aff5944))
* digests stay quiet about re-armed waits and fold rows the orchestrator has read ([#1086](https://github.com/ANT1OFF/gram/issues/1086)) ([ef2f0ee](https://github.com/ANT1OFF/gram/commit/ef2f0eea2f218e8edeb81b828edbafbfb39a70be))
* monitors wake once a failed CI run finishes, and rebinding keeps them ([#1108](https://github.com/ANT1OFF/gram/issues/1108)) ([db8aa12](https://github.com/ANT1OFF/gram/commit/db8aa12f31d5c32122915dfaf41b4b5f2d485201))
* **orchestration:** role prompts a quarter shorter, and agent texts true to the code ([#1113](https://github.com/ANT1OFF/gram/issues/1113)) ([d8f5311](https://github.com/ANT1OFF/gram/commit/d8f53117ffb9e8028f7a028ced9a73d9b104db01))
* **orchestration:** texts that point a role at a tool it lacks, or name the wrong cause ([#1128](https://github.com/ANT1OFF/gram/issues/1128)) ([52cc056](https://github.com/ANT1OFF/gram/commit/52cc0567a316a18a65753023508a0e77e200ca12))
* orchestrator digests and refusals say who closed, withdrew or can lift what ([#1088](https://github.com/ANT1OFF/gram/issues/1088)) ([837c6c8](https://github.com/ANT1OFF/gram/commit/837c6c82ff6e2bd109de7d39d9e9b313e9ebc832))
* runtime texts and the behaviours behind them tell the agent who acted and what it meant ([#1093](https://github.com/ANT1OFF/gram/issues/1093)) ([cd8dfb3](https://github.com/ANT1OFF/gram/commit/cd8dfb315d5b9dd6fb7c783be6c5a841edb51d66))
* say which cross-thread tools skip the card on your own worker, and what full autonomy asks ([#1087](https://github.com/ANT1OFF/gram/issues/1087)) ([fd2e2d9](https://github.com/ANT1OFF/gram/commit/fd2e2d9c9a797a64edc8af41cc2002ae0e26ed71))
* shared spawns open a new machine when the provider is full, and finished workers free their slot ([#1122](https://github.com/ANT1OFF/gram/issues/1122)) ([faecebb](https://github.com/ANT1OFF/gram/commit/faecebb587867a84b51cb9326c8a3a50e76011aa))
* **shared:** an empty or lost mirror never deletes the shared folder ([#1129](https://github.com/ANT1OFF/gram/issues/1129)) ([8833605](https://github.com/ANT1OFF/gram/commit/883360559fa5f364cf979314fb741f288ec0166f))
* shorter interrupt, stop and withdrawn-request notes ([#1089](https://github.com/ANT1OFF/gram/issues/1089)) ([bf1bc04](https://github.com/ANT1OFF/gram/commit/bf1bc04c2490e91638257b139e58ba43174b58d8))
* tell a session where it runs, and that a deliberate limit isn't an obstacle to work around ([#1084](https://github.com/ANT1OFF/gram/issues/1084)) ([55a584a](https://github.com/ANT1OFF/gram/commit/55a584afe4b80f4029da0bd4bb84b0f9b9d52a0b))
* **threads:** a model API's 402 reads as a spend cap with the host's words and a Raise cap link ([#1119](https://github.com/ANT1OFF/gram/issues/1119)) ([da23c8e](https://github.com/ANT1OFF/gram/commit/da23c8e200f5ca1e682097d072aabee2aa63a1f6))

## [1.45.0](https://github.com/ANT1OFF/gram/compare/v1.44.0...v1.45.0) (2026-11-26)


### Features

* remove the helper's suggested follow-up tasks and its thread plans ([#1078](https://github.com/ANT1OFF/gram/issues/1078)) ([92454e3](https://github.com/ANT1OFF/gram/commit/92454e39db5c068aff4398db594e4a6e591449f8))
* the Board draws one line per feature, with its plan in the Stage cell and its group as a tag ([#1077](https://github.com/ANT1OFF/gram/issues/1077)) ([2e3106e](https://github.com/ANT1OFF/gram/commit/2e3106e2772dc4de84a392f39c70bc0b0b72a50c))


### Bug Fixes

* workers read flat memory notes, ordinary typography and an object's key ([#1080](https://github.com/ANT1OFF/gram/issues/1080)) ([0ca6a0e](https://github.com/ANT1OFF/gram/commit/0ca6a0e6b3dc8631c02abcb57f286a6804ce02ce))

## [1.44.0](https://github.com/ANT1OFF/gram/compare/v1.43.0...v1.44.0) (2026-11-26)


### Features

* a PR's review rounds fold into one doc ([#1073](https://github.com/ANT1OFF/gram/issues/1073)) ([8f97d06](https://github.com/ANT1OFF/gram/commit/8f97d063d8be709d8757686990f1e4965702f94e))
* activate worktree setup and resume hooks in threads ([#1057](https://github.com/ANT1OFF/gram/issues/1057)) ([0aee8a8](https://github.com/ANT1OFF/gram/commit/0aee8a8c3e06eff7370b4daab85f18dffcd7b3b0))
* bind worktree hook consent to committed content ([#1055](https://github.com/ANT1OFF/gram/issues/1055)) ([78ec208](https://github.com/ANT1OFF/gram/commit/78ec2082ef17cc0fa1b7f649cdecc1847af5cac7))
* docs archive themselves after their PR merges or their worker is archived ([#1074](https://github.com/ANT1OFF/gram/issues/1074)) ([1d68d0d](https://github.com/ANT1OFF/gram/commit/1d68d0d66bf935380e5b8619169f1df268d2dee0))
* docs can be archived and restored, and the cap counts active docs ([#1071](https://github.com/ANT1OFF/gram/issues/1071)) ([dcb5c80](https://github.com/ANT1OFF/gram/commit/dcb5c808c9585a925a73a137500b01d8535d80ce))
* on-demand playbooks, and every role's tool catalogue about 10% smaller ([#1070](https://github.com/ANT1OFF/gram/issues/1070)) ([497b211](https://github.com/ANT1OFF/gram/commit/497b211d5ffe018008684952508003a485fcdd22))
* resolve and run committed worktree hooks ([#1053](https://github.com/ANT1OFF/gram/issues/1053)) ([4773d68](https://github.com/ANT1OFF/gram/commit/4773d681a86ebfea8a7110e03a94a146997193b2))
* route worktree hooks through their checkout host ([#1054](https://github.com/ANT1OFF/gram/issues/1054)) ([b796222](https://github.com/ANT1OFF/gram/commit/b79622265a6f7c3004cd0065a841cd6e6a87984d))
* the Docs pane searches, archives and restores ([#1075](https://github.com/ANT1OFF/gram/issues/1075)) ([d335947](https://github.com/ANT1OFF/gram/commit/d3359471767a29d5307007aabbbc817840f23886))
* use committed worktree setup in local merge checks ([#1058](https://github.com/ANT1OFF/gram/issues/1058)) ([98dbd4c](https://github.com/ANT1OFF/gram/commit/98dbd4ce096c50d15cb884ce2915e06fb86e8c99))


### Bug Fixes

* a worker's quiet signal keeps its place in its thread's queue, and lint exhaustive switches and type-only imports ([#1060](https://github.com/ANT1OFF/gram/issues/1060)) ([fcdae01](https://github.com/ANT1OFF/gram/commit/fcdae010a6bbe8b49230102a8c711de8a6c007ce))
* **embedding:** History row outcome, late places fade, Settings tab title, fold button name, quiet machine home lookup ([#1050](https://github.com/ANT1OFF/gram/issues/1050)) ([d4ffa43](https://github.com/ANT1OFF/gram/commit/d4ffa4332ba96f3c1de4a6ea78a7869379dba6ec))
* links styled as buttons are links again, for screen readers ([#1066](https://github.com/ANT1OFF/gram/issues/1066)) ([b43fe1e](https://github.com/ANT1OFF/gram/commit/b43fe1e8021d59b93556703a0651377e92ff8b7f))
* **security:** hold proposal approvals to who may make the change directly ([#1059](https://github.com/ANT1OFF/gram/issues/1059)) ([491f152](https://github.com/ANT1OFF/gram/commit/491f1521d878cf753762950eb71350fb11e29824))
* **security:** workers read memory notes with ARNs and ids, and lose only the section a secret is in ([#1072](https://github.com/ANT1OFF/gram/issues/1072)) ([5730519](https://github.com/ANT1OFF/gram/commit/57305199686977d27144696d7e47046198c1ae33))
* the mock backend builds contract errors with their own classes, and lint for it ([#1061](https://github.com/ANT1OFF/gram/issues/1061)) ([76ec700](https://github.com/ANT1OFF/gram/commit/76ec70075f326b0cbcf61d364cba0e019038a367))
* the pane header's thread menu keeps to its cap while it offers Continue in Codex ([#1068](https://github.com/ANT1OFF/gram/issues/1068)) ([507bd9f](https://github.com/ANT1OFF/gram/commit/507bd9f1621a5896eb2c4d673c48a46a462c9a77))
* the Workers panel keeps a merged worker with a pending wake in Waiting, as the sidebar does ([#1069](https://github.com/ANT1OFF/gram/issues/1069)) ([25cdc1e](https://github.com/ANT1OFF/gram/commit/25cdc1e4c0afcecea990012695409b09ae68c261))

## [1.43.0](https://github.com/ANT1OFF/gram/compare/v1.42.0...v1.43.0) (2026-11-25)


### Features

* **embed:** the app's account on the compact strip ([#1038](https://github.com/ANT1OFF/gram/issues/1038)) ([bbbceaf](https://github.com/ANT1OFF/gram/commit/bbbceaf0b44d55268b50a6816d125e19fc82c4ff))
* memory updates wait for both time and activity ([#1025](https://github.com/ANT1OFF/gram/issues/1025)) ([6df2875](https://github.com/ANT1OFF/gram/commit/6df28755d1ed8a591181f40eb80a61394b3a3548))
* **orchestration:** pack workers onto hosted machines, by the orchestrator's and the workers' own choice ([#1028](https://github.com/ANT1OFF/gram/issues/1028)) ([529de7f](https://github.com/ANT1OFF/gram/commit/529de7f2919e23299c8581f4162483de06d15dfb))


### Bug Fixes

* a click in the transcript no longer misses when the content moves under it ([#1046](https://github.com/ANT1OFF/gram/issues/1046)) ([5491548](https://github.com/ANT1OFF/gram/commit/5491548fd42978ad7e83f2387e93d81f84ae47ac))
* a file change streaming into the chat no longer flickers ([#1035](https://github.com/ANT1OFF/gram/issues/1035)) ([dd05dfc](https://github.com/ANT1OFF/gram/commit/dd05dfc851c77723ac4b51c0cd32a50fd3deaf3d))
* act on a provider's ask to move a hosted worker machine that dialled in after start ([#1031](https://github.com/ANT1OFF/gram/issues/1031)) ([7b873d9](https://github.com/ANT1OFF/gram/commit/7b873d9209ae9d5d5b14beb3d3d52475202755f5))
* await the promises the code dropped, and lint for them ([#1033](https://github.com/ANT1OFF/gram/issues/1033)) ([ad31799](https://github.com/ANT1OFF/gram/commit/ad3179939e2ad63e151ec5d34eea4551176d18d1))
* scrolling a Markdown preview no longer flashes code and table buttons ([#1034](https://github.com/ANT1OFF/gram/issues/1034)) ([0188c77](https://github.com/ANT1OFF/gram/commit/0188c77e0917a8e306e07b862df4b3a7beb1baec))
* three e2e specs no longer fail on a slow CI runner ([#1041](https://github.com/ANT1OFF/gram/issues/1041)) ([28c2511](https://github.com/ANT1OFF/gram/commit/28c2511a3db492d30a4b9033cfa460dae95b446b))

## [1.42.0](https://github.com/ANT1OFF/gram/compare/v1.41.0...v1.42.0) (2026-11-24)


### Features

* an orchestrator sees and manages its whole workspace's Waiting on you ([#1022](https://github.com/ANT1OFF/gram/issues/1022)) ([96f82e5](https://github.com/ANT1OFF/gram/commit/96f82e599ba5d76eb01a135b48be3b4c91b1d1fb))
* lightweight memory updates with Auto mode, schedule and revert ([#1020](https://github.com/ANT1OFF/gram/issues/1020)) ([ced9591](https://github.com/ANT1OFF/gram/commit/ced959160bc36e45e48da681f6b6363966beecd1))


### Bug Fixes

* keep the Inbox still while busy workers ask and edit ([#1021](https://github.com/ANT1OFF/gram/issues/1021)) ([c0b0886](https://github.com/ANT1OFF/gram/commit/c0b0886a3e70a6c31592907f133522c8adc6d985))
* **machines:** pace worker-machine releases, retry them durably, and release archived workers' machines ([#1023](https://github.com/ANT1OFF/gram/issues/1023)) ([5cb7675](https://github.com/ANT1OFF/gram/commit/5cb76756eea35e9e4d486f51cf87ee1b077c0bf4))

## [1.41.0](https://github.com/ANT1OFF/gram/compare/v1.40.0...v1.41.0) (2026-11-24)


### Features

* move a hosted worker machine when its provider asks ([#1018](https://github.com/ANT1OFF/gram/issues/1018)) ([59ac944](https://github.com/ANT1OFF/gram/commit/59ac9448b6373123224dab097022692859fa86f3))
* **orchestration:** request_resources, so a worker's own machine grows for heavy work and shrinks back ([#1017](https://github.com/ANT1OFF/gram/issues/1017)) ([7d969d4](https://github.com/ANT1OFF/gram/commit/7d969d491c127d57302034c0b3a17cc9a4d372a0))


### Bug Fixes

* a Codex open that gets no answer no longer blocks every later Codex thread ([#1016](https://github.com/ANT1OFF/gram/issues/1016)) ([822dc9b](https://github.com/ANT1OFF/gram/commit/822dc9bdd036ab131a19404d4f548de8a28b1dff))
* harden git argument handling for repository-supplied names ([#1012](https://github.com/ANT1OFF/gram/issues/1012)) ([a032a92](https://github.com/ANT1OFF/gram/commit/a032a926097e2a7c2cba4a4cd3e1b10b3bffe85d))

## [1.40.0](https://github.com/ANT1OFF/gram/compare/v1.39.0...v1.40.0) (2026-11-24)


### Features

* a thread whose machine is replaced waits for it and carries on ([#1014](https://github.com/ANT1OFF/gram/issues/1014)) ([d08e6ee](https://github.com/ANT1OFF/gram/commit/d08e6ee367dd44a5d6b4885cd0f0a419872b8ea7))
* **server:** ask for a stopped machine ahead of a due wake or a draft being typed ([#1013](https://github.com/ANT1OFF/gram/issues/1013)) ([09f77b8](https://github.com/ANT1OFF/gram/commit/09f77b8488d3b40f43adda62f1da5ffa0b6e3814))
* Waiting on you items end as done, dismissed or withdrawn ([#1007](https://github.com/ANT1OFF/gram/issues/1007)) ([9ae6dcb](https://github.com/ANT1OFF/gram/commit/9ae6dcb01a092b06b2f4328615dec3268cfc44af))


### Performance Improvements

* **shared:** a newly joined machine's first session no longer waits for the whole shared folder ([#1010](https://github.com/ANT1OFF/gram/issues/1010)) ([9b7465f](https://github.com/ANT1OFF/gram/commit/9b7465f7e9b1ae9c3a567cbade5b9cf160e6e41e))
* stop the server realpathing every kept folder for every thread path ([#1015](https://github.com/ANT1OFF/gram/issues/1015)) ([ffe0f88](https://github.com/ANT1OFF/gram/commit/ffe0f8896a60e48f3098d36d2ae13f4b59bdadc5))

## [1.39.0](https://github.com/ANT1OFF/gram/compare/v1.38.0...v1.39.0) (2026-11-22)


### Features

* **embed:** a host's decision hook decides its replies, and a host can open answers to members ([#999](https://github.com/ANT1OFF/gram/issues/999)) ([5d52449](https://github.com/ANT1OFF/gram/commit/5d52449c80587372ffb7603f0866853ad619589b))
* **embed:** an embedding app can keep a person's look in the browser ([#997](https://github.com/ANT1OFF/gram/issues/997)) ([ce14a62](https://github.com/ANT1OFF/gram/commit/ce14a620a8f592c9a58369660bd3f89f92b86cd5))
* **server:** measure when on-demand worker machines could pause, observe only ([#995](https://github.com/ANT1OFF/gram/issues/995)) ([9addc19](https://github.com/ANT1OFF/gram/commit/9addc193fe51b52ca6a48a8ec4fc2b29c4ba0060))
* **sidebar:** show a machine's real state on its icon, with why and since when on hover ([#993](https://github.com/ANT1OFF/gram/issues/993)) ([914344e](https://github.com/ANT1OFF/gram/commit/914344e0621f36db40340e7369d96b5208c7c01c))
* **verify:** run an added project's default-branch recipe without asking ([#998](https://github.com/ANT1OFF/gram/issues/998)) ([4e4f704](https://github.com/ANT1OFF/gram/commit/4e4f70414c4e4601d59c1b38ffb0fdfb5cfff02c))


### Bug Fixes

* a question card follows the question's state, and an answer can be updated ([#1003](https://github.com/ANT1OFF/gram/issues/1003)) ([36da5b7](https://github.com/ANT1OFF/gram/commit/36da5b765c4bd2ec8d2981cdcc5c01e0c6c691e3))
* **orchestration:** release a hosted worker machine once its workers are over ([#994](https://github.com/ANT1OFF/gram/issues/994)) ([e11703f](https://github.com/ANT1OFF/gram/commit/e11703fd3fd4e48eff7fb2527edbb81c97dd01b5))
* preview a worker's file from the right pane, and show what it wrote once it's gone ([#1001](https://github.com/ANT1OFF/gram/issues/1001)) ([3cc6632](https://github.com/ANT1OFF/gram/commit/3cc66322ce5a771489bee5fd379e267cdbe3438f))
* **server:** bound the set-aside status call and keep set-aside out of release-pass failures ([#1002](https://github.com/ANT1OFF/gram/issues/1002)) ([86c80a6](https://github.com/ANT1OFF/gram/commit/86c80a6970de014b91bcb9282d84e2bb5dd3a89c))
* **server:** count only hosted machines that cost something, and give back unused ones ([#1000](https://github.com/ANT1OFF/gram/issues/1000)) ([aad135d](https://github.com/ANT1OFF/gram/commit/aad135dfe7dce9770b50d4e5d725a7ccc428d4f2))
* **server:** keep worker restore errors retryable ([#992](https://github.com/ANT1OFF/gram/issues/992)) ([d629646](https://github.com/ANT1OFF/gram/commit/d629646d49df0c2f624d9c422b91d349c98fb032))

## [1.38.0](https://github.com/ANT1OFF/gram/compare/v1.37.0...v1.38.0) (2026-11-22)


### Features

* **desktop:** open a hosted server's site in a window of its own, and let a send from it ask this machine ([#989](https://github.com/ANT1OFF/gram/issues/989)) ([51078c4](https://github.com/ANT1OFF/gram/commit/51078c4a311d216dbdc172abe2bfcd3ca7ed4db4))
* **embedding:** files on a host's messages and replies, and every reply asked of the decision hook ([#988](https://github.com/ANT1OFF/gram/issues/988)) ([f8a949d](https://github.com/ANT1OFF/gram/commit/f8a949d4f6ad6fb24992fc6dd315d9ce0a27a300))
* **host:** a joined machine can give its sessions an MCP server of its own ([#985](https://github.com/ANT1OFF/gram/issues/985)) ([94f3e0e](https://github.com/ANT1OFF/gram/commit/94f3e0e265c4631ee25ca3fb09e76bc268ec80b0))
* **server:** a turn a person started from their lent device may run a command, read a file or list a folder there ([#986](https://github.com/ANT1OFF/gram/issues/986)) ([6795d95](https://github.com/ANT1OFF/gram/commit/6795d95658f8102b79fa48847c8722d0aaa387bd))


### Bug Fixes

* **server:** resume relayed workers after machine loss ([#991](https://github.com/ANT1OFF/gram/issues/991)) ([f185d50](https://github.com/ANT1OFF/gram/commit/f185d50cb2eceb6a7ebe661dac7268dbcbc6b167))
* **web:** model search across agents, current agent on Close, profile runs Done, autonomy's source ([#984](https://github.com/ANT1OFF/gram/issues/984)) ([ced0fd2](https://github.com/ANT1OFF/gram/commit/ced0fd217748a5952fdb05b1aa66e0125aed2b67))

## [1.37.0](https://github.com/ANT1OFF/gram/compare/v1.36.0...v1.37.0) (2026-11-22)


### Features

* **embedding:** an approval's ask.opened carries its command, the model's words and why it asks ([#975](https://github.com/ANT1OFF/gram/issues/975)) ([c81ae60](https://github.com/ANT1OFF/gram/commit/c81ae6091e557a48d7816cfe8938ea37d79239b3))
* **embedding:** the scheduler, object store and host provider take a token file ([#979](https://github.com/ANT1OFF/gram/issues/979)) ([404aed7](https://github.com/ANT1OFF/gram/commit/404aed7363a61cca29060473afb1d6b29b2f86cf))
* **server:** a headless server takes a lent device's dial through the front ([#982](https://github.com/ANT1OFF/gram/issues/982)) ([6db2645](https://github.com/ANT1OFF/gram/commit/6db2645f72658f1565c925364ac62d6da44acdfe))
* **web:** TreeChart draws left to right and opens on a focused entry with its ancestors in view ([#980](https://github.com/ANT1OFF/gram/issues/980)) ([aeb8018](https://github.com/ANT1OFF/gram/commit/aeb8018c56cbea9da0512bfbe7190d430c3e46bb))


### Bug Fixes

* a recap in questions.md can't become a question, and a divider says why a failed session wasn't saved ([#971](https://github.com/ANT1OFF/gram/issues/971)) ([6086012](https://github.com/ANT1OFF/gram/commit/6086012565934e35762a6cd5891ad32d0fd5302a))
* **host:** a machine's own proxy rewrite of a clone's origin still reaches that repository ([#983](https://github.com/ANT1OFF/gram/issues/983)) ([ec53e00](https://github.com/ANT1OFF/gram/commit/ec53e00e243f5c10d8989ce820bfaa4939145e82))
* **server:** log why managed local checks fail ([#976](https://github.com/ANT1OFF/gram/issues/976)) ([97ef04d](https://github.com/ANT1OFF/gram/commit/97ef04d154425b7ea35f483207c80c1a36d8b61d))
* thread moves, held worker briefs and sent workers lose nothing (three TLA+ models) ([#981](https://github.com/ANT1OFF/gram/issues/981)) ([d1b2e2b](https://github.com/ANT1OFF/gram/commit/d1b2e2b067b29b7bbfdc39073fb3107eb39a3185))
* **web:** a dismissed document chip stays dismissed ([#972](https://github.com/ANT1OFF/gram/issues/972)) ([734bdf6](https://github.com/ANT1OFF/gram/commit/734bdf6029682aef557d73dbfc308e20c924749d))
* **web:** first-run setup says one agent is enough, leads with it and copies its install command ([#974](https://github.com/ANT1OFF/gram/issues/974)) ([d3726dd](https://github.com/ANT1OFF/gram/commit/d3726dd7f446dcf4b7349ab470e839973c3dd60a))
* **web:** phone answers, the thread move's review and workers sent to a server say what happens ([#978](https://github.com/ANT1OFF/gram/issues/978)) ([aaa7f85](https://github.com/ANT1OFF/gram/commit/aaa7f8520e6cfdd26c58120c67e3329d3df7a20b))
* **web:** reviewing a push, answering a worker and recovering a paused orchestrator say what happened and what's next ([#973](https://github.com/ANT1OFF/gram/issues/973)) ([50f29b5](https://github.com/ANT1OFF/gram/commit/50f29b5a5fb6c1b462db979a3215851a15bb4f46))

## [1.36.0](https://github.com/ANT1OFF/gram/compare/v1.35.0...v1.36.0) (2026-11-22)


### Features

* keep the orchestrator's questions in the server store, with questions.md written from it ([#968](https://github.com/ANT1OFF/gram/issues/968)) ([bdb3eb3](https://github.com/ANT1OFF/gram/commit/bdb3eb373f67e08c079f77fa5c9f26efa06d012d))
* **kit:** DataTable and TreeChart for embedding apps' pages ([#960](https://github.com/ANT1OFF/gram/issues/960)) ([81b92d3](https://github.com/ANT1OFF/gram/commit/81b92d34cf79af2e20ca502ddc24f6db0aaf9d72))
* **kit:** TreeChart stands childless children in a column and can open fitted ([#961](https://github.com/ANT1OFF/gram/issues/961)) ([ef2a543](https://github.com/ANT1OFF/gram/commit/ef2a5434fa46b036ffd4a8126298c5209664f543))
* **web:** a step to take opens its link from a button, and its text can be selected ([#965](https://github.com/ANT1OFF/gram/issues/965)) ([89a2ecd](https://github.com/ANT1OFF/gram/commit/89a2ecdd17ca14f3832bc94a0afea024a3ec60dc))


### Bug Fixes

* adding a repository behind a GitHub route, worker questions while paused, and Continue in on a headless server ([#959](https://github.com/ANT1OFF/gram/issues/959)) ([b02354a](https://github.com/ANT1OFF/gram/commit/b02354aa027007f4f1294c36f0842fe36cee87b4))
* **ci:** keep a pull request's Linux packages for a day, not a week ([#963](https://github.com/ANT1OFF/gram/issues/963)) ([062d9a4](https://github.com/ANT1OFF/gram/commit/062d9a41f74222cf9856064896c97ab664e63fb6))
* resuming a thread whose folder is the clone sets other changes aside; ci: shorter artifact retention ([#964](https://github.com/ANT1OFF/gram/issues/964)) ([72eca34](https://github.com/ANT1OFF/gram/commit/72eca34cf32e07c76cfe40396c69ff10485dba41))
* **server:** a managed local check stops once its result can't be used ([#970](https://github.com/ANT1OFF/gram/issues/970)) ([dac6452](https://github.com/ANT1OFF/gram/commit/dac6452378b8d2dedc1d93668fd7cdbacb8c29bb))
* **server:** a worker's session leaves out the blocking ask tool ([#958](https://github.com/ANT1OFF/gram/issues/958)) ([65010f4](https://github.com/ANT1OFF/gram/commit/65010f4fc881906f94ac7e64e7f01c7c2404e72e))
* **web:** New workspace, worker questions and Continue in say what happened and what to do next ([#969](https://github.com/ANT1OFF/gram/issues/969)) ([7517ffd](https://github.com/ANT1OFF/gram/commit/7517ffd0ad3c31f7d496ed5f59e093ec9804c7a0))

## [1.35.0](https://github.com/ANT1OFF/gram/compare/v1.34.0...v1.35.0) (2026-11-21)


### Features

* **embed:** the title bar and tab say Not found on an address with no page ([#956](https://github.com/ANT1OFF/gram/issues/956)) ([ee9b3f0](https://github.com/ANT1OFF/gram/commit/ee9b3f04bb0a7ce48357abed81ee51fe510f8a7c))


### Bug Fixes

* **git:** pin checked origin URLs and neutralise repository HTTP transport keys ([#951](https://github.com/ANT1OFF/gram/issues/951)) ([9534a5b](https://github.com/ANT1OFF/gram/commit/9534a5b58c1e594ce1c9341a0aa74e7fb939df9c))
* **server:** say a hosted PR waits for its base's declared CI ([#953](https://github.com/ANT1OFF/gram/issues/953)) ([449f7a3](https://github.com/ANT1OFF/gram/commit/449f7a3af2259768b580ed5257047ab14ec612bf))
* **server:** the event sink's backfill never sends a reply still streaming ([#957](https://github.com/ANT1OFF/gram/issues/957)) ([1a4cbf6](https://github.com/ANT1OFF/gram/commit/1a4cbf6e3386d2f83f423e3eebdfb73110c255df))


### Performance Improvements

* **host:** a host for one agent starts its first session sooner ([#955](https://github.com/ANT1OFF/gram/issues/955)) ([c0ad1be](https://github.com/ANT1OFF/gram/commit/c0ad1be243c8de993485a6457943cae067ebdd15))

## [1.34.0](https://github.com/ANT1OFF/gram/compare/v1.33.0...v1.34.0) (2026-11-21)


### Features

* **shell:** name this computer to a hosted server's sign-in page ([#950](https://github.com/ANT1OFF/gram/issues/950)) ([d14bfeb](https://github.com/ANT1OFF/gram/commit/d14bfeb6eddb4ed7c0e6af3668188fbb20dc36cf))
* **web:** a hosted server's worker machine shows the server's mark, not its id ([#943](https://github.com/ANT1OFF/gram/issues/943)) ([55e1203](https://github.com/ANT1OFF/gram/commit/55e1203897aa5b978fcf39f274d31d9c248fe39b))
* **web:** the worker pane's Terminal tab is your own shell in the worker's worktree ([#942](https://github.com/ANT1OFF/gram/issues/942)) ([0afeed0](https://github.com/ANT1OFF/gram/commit/0afeed0f0fb71d1b0d2897c27b911551d5413536))


### Bug Fixes

* **git:** route every fetch and push to origin through one checked helper ([#949](https://github.com/ANT1OFF/gram/issues/949)) ([54d754b](https://github.com/ANT1OFF/gram/commit/54d754b23417fd81682139e192eb5e9f35eea98d))
* release-stable test removes its temp folders ([#947](https://github.com/ANT1OFF/gram/issues/947)) ([3311d6b](https://github.com/ANT1OFF/gram/commit/3311d6b66aa72fb8827b4b192ae301c1dec1f4fc))
* **server:** behind a GitHub route every gh call is made for a thread ([#946](https://github.com/ANT1OFF/gram/issues/946)) ([383b08e](https://github.com/ANT1OFF/gram/commit/383b08e68993f44c444eebcec3f0f69fe4f765cc))
* **server:** gate a provisioned machine's PR on CI, not a full check there ([#948](https://github.com/ANT1OFF/gram/issues/948)) ([6159c6b](https://github.com/ANT1OFF/gram/commit/6159c6b688464b85b84667c574b28782d1ba345f))
* **server:** refuse an embedding answer that names no card when the card has a key ([#940](https://github.com/ANT1OFF/gram/issues/940)) ([9653021](https://github.com/ANT1OFF/gram/commit/965302127d5ef3b7bee26213aee5bd0705860fd8))
* **server:** relay a hosted server's reason when it refuses a worker machine's start ([#944](https://github.com/ANT1OFF/gram/issues/944)) ([fe7d283](https://github.com/ANT1OFF/gram/commit/fe7d28365eaf49cdd11015536c86a8f51e5568f4))
* **web:** on a headless server the New form starts in one of its projects instead of browsing its disk ([#945](https://github.com/ANT1OFF/gram/issues/945)) ([3bb0322](https://github.com/ANT1OFF/gram/commit/3bb0322ed86eaa814f64f24e69380955394e0588))

## [1.33.0](https://github.com/ANT1OFF/gram/compare/v1.32.0...v1.33.0) (2026-11-21)


### Features

* a feature map of where things are on screen, and `bun run drive` ([#874](https://github.com/ANT1OFF/gram/issues/874)) ([d062c94](https://github.com/ANT1OFF/gram/commit/d062c940c0f11174644fe623afde4b6d26eae94c))
* a profile can limit a thread to the models its deployment serves it ([#862](https://github.com/ANT1OFF/gram/issues/862)) ([b48503b](https://github.com/ANT1OFF/gram/commit/b48503bd18d18ba37c294e651d49f01fd49a737a))
* a worker's Proof shows the screenshots its verify drivers kept ([#894](https://github.com/ANT1OFF/gram/issues/894)) ([ba14123](https://github.com/ANT1OFF/gram/commit/ba14123d2c8b4a0009a307a3d61bd2fe3205e6b8))
* a worker's Proof tool shows Gram's record of its verify drivers ([#884](https://github.com/ANT1OFF/gram/issues/884)) ([831dbce](https://github.com/ANT1OFF/gram/commit/831dbce466bba67f82accb7c8edcfb031329e5d5))
* Antigravity (Google's agent) on the user's own Google plan, on a shared ACP harness ([#928](https://github.com/ANT1OFF/gram/issues/928)) ([448f806](https://github.com/ANT1OFF/gram/commit/448f806fcacaa14f5f07a684831284ad8d4e99f9))
* **browser:** a remote thread's page browses its own machine's loopback ([#865](https://github.com/ANT1OFF/gram/issues/865)) ([7ea2b1a](https://github.com/ANT1OFF/gram/commit/7ea2b1ae440f1f232da5ac6ff6af57b2d8d59d2d))
* done reports carry Gram's record of required verify drivers, and gram's own recipe ([#870](https://github.com/ANT1OFF/gram/issues/870)) ([4cf4551](https://github.com/ANT1OFF/gram/commit/4cf4551fc7e5f0212365d905d0098eaf30da79ab))
* **embedding:** a thread's upsert carries why its last turn failed ([#879](https://github.com/ANT1OFF/gram/issues/879)) ([9b815fe](https://github.com/ANT1OFF/gram/commit/9b815fe27842f462b13e86272cb714413b046595))
* **embedding:** an orchestrator's questions and its pause reach the event sink ([#854](https://github.com/ANT1OFF/gram/issues/854)) ([2bb0b9b](https://github.com/ANT1OFF/gram/commit/2bb0b9bb8545b8f0fc0defc2905286ce14018aaf))
* **embedding:** thread.status says why a thread is in error ([#906](https://github.com/ANT1OFF/gram/issues/906)) ([f7ab3d9](https://github.com/ANT1OFF/gram/commit/f7ab3d9189ec5d7224293d87c2fc753820973610))
* Grok Build as an agent on the user's own subscription, and xAI's API as a gateway ([#868](https://github.com/ANT1OFF/gram/issues/868)) ([6ec2107](https://github.com/ANT1OFF/gram/commit/6ec21075bc3e797d650eb42a643842e52139de1c))
* **host:** let a launcher give the host a token its dials carry ([#912](https://github.com/ANT1OFF/gram/issues/912)) ([7e5cf0f](https://github.com/ANT1OFF/gram/commit/7e5cf0f86293141a1cb9521b629e88cbcaa760bc))
* **host:** loopback tunnels to a machine's own dev server ports ([#860](https://github.com/ANT1OFF/gram/issues/860)) ([5a76e7a](https://github.com/ANT1OFF/gram/commit/5a76e7a18e9c70b41b70cf03ec507729a68bab84))
* **orchestration:** a desktop's stops and releases carry the hosted server's fences, and round 28's two minor fixes ([#925](https://github.com/ANT1OFF/gram/issues/925)) ([8f4277a](https://github.com/ANT1OFF/gram/commit/8f4277a4999aea590fdc08b1d6a8e60e386efd66))
* **orchestration:** desktop workers on a signed-in hosted server's machines ([#845](https://github.com/ANT1OFF/gram/issues/845)) ([a519b80](https://github.com/ANT1OFF/gram/commit/a519b8068016d5660018147a45d07a0cd44975f5))
* **shell,web:** the user can let a local preview page use WebRTC, and an agent can't ([#926](https://github.com/ANT1OFF/gram/issues/926)) ([b6ae5b7](https://github.com/ANT1OFF/gram/commit/b6ae5b7fa8e53d6b6f84f60ab959adcb98059c88))
* **theme:** a rail token, a sunk side panel beside a list ([#889](https://github.com/ANT1OFF/gram/issues/889)) ([215aee7](https://github.com/ANT1OFF/gram/commit/215aee7c26dd09b3e20f6b33bb4a5a8b4d070c55))
* **themes:** publish the palette as data ([#910](https://github.com/ANT1OFF/gram/issues/910)) ([df52a9b](https://github.com/ANT1OFF/gram/commit/df52a9bce44f360e18bae70f9a3c68d4b09e7cca))
* verify recipes and the verify tool ([#850](https://github.com/ANT1OFF/gram/issues/850)) ([48e6cdf](https://github.com/ANT1OFF/gram/commit/48e6cdfec0147d3882525f2aa2c05d713e3015b2))
* **web:** notices go where their scope is — toasts out of the worker pane, machine diagnostics to Notification history, repeats once ([#838](https://github.com/ANT1OFF/gram/issues/838)) ([2948b0b](https://github.com/ANT1OFF/gram/commit/2948b0bf5067657e4cd84d7edba9e70fc067d74d))
* **web:** people and agents in the kit — Avatar, AvatarRow, TreeList, and sidebar marks and linked headings ([#844](https://github.com/ANT1OFF/gram/issues/844)) ([91e9a8c](https://github.com/ANT1OFF/gram/commit/91e9a8c76f6c10952a2321f8f55996e1520cfe9e))
* **web:** pick a workspace's environment, and run it on a machine of its own ([#869](https://github.com/ANT1OFF/gram/issues/869)) ([af6d6dd](https://github.com/ANT1OFF/gram/commit/af6d6dd589dd77231ff3e925372c9e3b3f688be8))


### Bug Fixes

* **agents,server,web:** no pastable command from an unsafe path, out-of-folder Grok edits ask, Codex refuses a trusted project layer on someone else's tree, folder trust counts all of .claude ([#898](https://github.com/ANT1OFF/gram/issues/898)) ([9068c97](https://github.com/ANT1OFF/gram/commit/9068c97bf7d0ec4e6d23c2a6a7299566e214e578))
* **agents:** a Codex card's id carries its session's own scope ([#917](https://github.com/ANT1OFF/gram/issues/917)) ([1a8e60c](https://github.com/ANT1OFF/gram/commit/1a8e60c978b01e87522abbbb7683a58f1d92130a))
* **agents:** Claude Code's version notice shows once per installed version, and only past a 10-patch skew ([#837](https://github.com/ANT1OFF/gram/issues/837)) ([1358a27](https://github.com/ANT1OFF/gram/commit/1358a270a81e4d6212d4bf3a733e86d189caf620))
* **browser:** browser_console reads a local page's lines, redacted ([#909](https://github.com/ANT1OFF/gram/issues/909)) ([63ee498](https://github.com/ANT1OFF/gram/commit/63ee498644e59913f6d2e090cd16b58223a0494f))
* **browser:** the image leaves the server's browser off, and an unsandboxed one serves only this machine's threads ([#905](https://github.com/ANT1OFF/gram/issues/905)) ([88ed476](https://github.com/ANT1OFF/gram/commit/88ed4767a1014880247ed2145a5a03dda694782b))
* **check:** apps/web/tsconfig.json back to plain JSON, and affected.mjs refuses one that isn't ([#890](https://github.com/ANT1OFF/gram/issues/890)) ([6ad2a54](https://github.com/ANT1OFF/gram/commit/6ad2a5497e9aa9bdedecf61e3f9d9f88e18fe526))
* **desktop,shell:** the shipped native probe runs no caller's code, and pinned and local preview pages have no WebRTC ([#913](https://github.com/ANT1OFF/gram/issues/913)) ([49b3105](https://github.com/ANT1OFF/gram/commit/49b3105c73a8db0a8915553396287a60e30ff601))
* **embedding:** a timer never ends a wait before its time ([#919](https://github.com/ANT1OFF/gram/issues/919)) ([f54b1bd](https://github.com/ANT1OFF/gram/commit/f54b1bd8555a61cd9993697fbb7fdc5f50000a4c))
* **fs:** file previews and browser evidence stay off the server's own disk for remote or shared threads ([#904](https://github.com/ANT1OFF/gram/issues/904)) ([c0cb9df](https://github.com/ANT1OFF/gram/commit/c0cb9dfcb364c080866176f3a08b3ead0ea2c62b))
* **git,server:** a GitHub read made for a thread goes out as that thread's ([#934](https://github.com/ANT1OFF/gram/issues/934)) ([bd83d93](https://github.com/ANT1OFF/gram/commit/bd83d937dcd2ffda96933243c457ab05f818bcc8))
* **git:** a merge freeze holds its own workspace's merges, every workspace's only on the user's yes ([#918](https://github.com/ANT1OFF/gram/issues/918)) ([a411367](https://github.com/ANT1OFF/gram/commit/a411367804e8de7f25b9dfcd6b28fdd724dce921))
* **git:** change requests aren't lost past the review window, and a freeze disarms only Gram's own PRs ([#915](https://github.com/ANT1OFF/gram/issues/915)) ([68f23c8](https://github.com/ANT1OFF/gram/commit/68f23c89be4077852713a5ff57c6901a6d2de2e6))
* **git:** Gram's own git runs no hook or nested repository's config, gh gets the guard, and a headless server runs nothing in its own folders ([#885](https://github.com/ANT1OFF/gram/issues/885)) ([6160ac6](https://github.com/ANT1OFF/gram/commit/6160ac6f22216ee09191ce566440ff5c6b677fd6))
* **git:** kept work comes back on a fresh clone whose main moved on ([#933](https://github.com/ANT1OFF/gram/issues/933)) ([ba59212](https://github.com/ANT1OFF/gram/commit/ba59212858d9240272ada4831d4630f6058f37d6))
* **grok:** a failed Grok Build turn says what the provider answered ([#923](https://github.com/ANT1OFF/gram/issues/923)) ([6175c47](https://github.com/ANT1OFF/gram/commit/6175c473e17cde4f4237d128ec4a8b59df4be178))
* **host:** a machine's recorded folder never claims this server's own folders ([#920](https://github.com/ANT1OFF/gram/issues/920)) ([c3e1b44](https://github.com/ANT1OFF/gram/commit/c3e1b44bdef3337136e07f68b21321e699724c74))
* **host:** hold a host's failure text and thread folders to what Gram records ([#907](https://github.com/ANT1OFF/gram/issues/907)) ([dc11023](https://github.com/ANT1OFF/gram/commit/dc11023980f0399a6ddc4b3e2ef30916a473dee3))
* **host:** hold a machine's path to a size in the placement refusal ([#924](https://github.com/ANT1OFF/gram/issues/924)) ([831073b](https://github.com/ANT1OFF/gram/commit/831073bf48c2c80cdd5e4ef48279dd7b87879e17))
* **lint:** local-checks fixture hashes its protected blob through the test-repo helper ([#897](https://github.com/ANT1OFF/gram/issues/897)) ([2eacbbd](https://github.com/ANT1OFF/gram/commit/2eacbbd14d0f1c2b0f0af6f16e954c7760dce825))
* **orchestration:** a burst of uncarded spawns starts no worker past the cap ([#914](https://github.com/ANT1OFF/gram/issues/914)) ([540ed5d](https://github.com/ANT1OFF/gram/commit/540ed5d1f5a79c7fef934baf1d2dce7602fdf6b1))
* **orchestration:** a retried release keeps its run, an older server's refusal is held off, and an expired fence is logged ([#931](https://github.com/ANT1OFF/gram/issues/931)) ([58e9853](https://github.com/ANT1OFF/gram/commit/58e9853615b2fe0624308293f796bdff137be3b8))
* **orchestration:** a user's message to a worker no longer holds back its orchestrator ([#839](https://github.com/ANT1OFF/gram/issues/839)) ([66af7e4](https://github.com/ANT1OFF/gram/commit/66af7e45fe457718e4adb086a83574bbfb248639))
* **orchestration:** embedded Gram's worker machines behave as before [#845](https://github.com/ANT1OFF/gram/issues/845) ([#892](https://github.com/ANT1OFF/gram/issues/892)) ([856ae1a](https://github.com/ANT1OFF/gram/commit/856ae1a0ef910e2489e70c5fb0583b3aec90319e))
* **orchestration:** round 17's three defects in desktop workers on hosted machines ([#891](https://github.com/ANT1OFF/gram/issues/891)) ([f228cee](https://github.com/ANT1OFF/gram/commit/f228cee3da61fbee5fa51d67db54c8db9ea8878b))
* **readers:** private threads' workspaces stay private by project, id, tool, listing and restart ([#911](https://github.com/ANT1OFF/gram/issues/911)) ([36d0e2d](https://github.com/ANT1OFF/gram/commit/36d0e2d5a6fa8579a9af76c819bc92bf2822c1b7))
* **runtime:** a session can't rewrite server-raised cards, people's messages or other threads' hook state ([#908](https://github.com/ANT1OFF/gram/issues/908)) ([bcd882c](https://github.com/ANT1OFF/gram/commit/bcd882c39840af42dbe640207d860e772f08506a))
* **security:** the Preview's local pages run no shared worker ([#831](https://github.com/ANT1OFF/gram/issues/831)) ([d4a195a](https://github.com/ANT1OFF/gram/commit/d4a195aee2aa32cc7980ff2de606d52bcf8f9497))
* **server:** a headless server's machine status names blocked threads, and New project can add a repository there, or says why not ([#849](https://github.com/ANT1OFF/gram/issues/849)) ([9870c45](https://github.com/ANT1OFF/gram/commit/9870c4526753d882eccc9026272f3ad616b8d065))
* **server:** a project's repository is the origin it was added with ([#932](https://github.com/ANT1OFF/gram/issues/932)) ([6cdc165](https://github.com/ANT1OFF/gram/commit/6cdc165c05ef095b8ebec0d4d65e2c461f7b0fd6))
* **server:** a reply never goes on over a finished one, and a hook answer binds to its request ([#922](https://github.com/ANT1OFF/gram/issues/922)) ([5c42d6a](https://github.com/ANT1OFF/gram/commit/5c42d6a94c1984cb887c5d2519938c394a98c7df))
* **server:** a server no shell runs stops its sessions on SIGTERM, within a bound ([#835](https://github.com/ANT1OFF/gram/issues/835)) ([992f411](https://github.com/ANT1OFF/gram/commit/992f4115bfc17a67964fa0ff181892a1bbdd197d))
* **server:** a worker's CI, merges, runs, review rounds and babysitting wake the worker and never notify the user ([#840](https://github.com/ANT1OFF/gram/issues/840)) ([78de1f8](https://github.com/ANT1OFF/gram/commit/78de1f8f868f8c37f1aa9fd32d5541f6fd7816cd))
* **server:** an agent's review-request and open-PR lists hold only repositories its thread works in ([#935](https://github.com/ANT1OFF/gram/issues/935)) ([eb2abb4](https://github.com/ANT1OFF/gram/commit/eb2abb4a09d9f57ec8941f51ed7cfbe3bc48872f))
* **server:** an answer is for the card it was given for, and a path read here follows this disk ([#930](https://github.com/ANT1OFF/gram/issues/930)) ([487daa3](https://github.com/ANT1OFF/gram/commit/487daa31b3f48918ad8d9bfba93361a2c8ae649a))
* **server:** behind a GitHub route, an agent reads only the repositories its thread works in ([#916](https://github.com/ANT1OFF/gram/issues/916)) ([1b1d732](https://github.com/ANT1OFF/gram/commit/1b1d732ec4c8d55ee014ab70742924bfad9351f7))
* **server:** the default-branch watch reads GitHub as the workspace's orchestrator ([#936](https://github.com/ANT1OFF/gram/issues/936)) ([3ff8583](https://github.com/ANT1OFF/gram/commit/3ff8583c3737f10e30193c7bcaf6ad7630aa0d29))
* **server:** the launch cookie alone opens nothing but the app's files ([#929](https://github.com/ANT1OFF/gram/issues/929)) ([9b5d2b0](https://github.com/ANT1OFF/gram/commit/9b5d2b0d0fade110e3d10bd9288b3a863460a493))
* **themes:** light palettes layer like dark: chrome, a page under white, white cards ([#901](https://github.com/ANT1OFF/gram/issues/901)) ([0bc2ecd](https://github.com/ANT1OFF/gram/commit/0bc2ecd392e611882467fde441f514be2fa95ca8))
* **themes:** palette.json follows [#901](https://github.com/ANT1OFF/gram/issues/901), and Petrol, Tokyo Light and Latte keep their sidebar behind the page ([#937](https://github.com/ANT1OFF/gram/issues/937)) ([b6b3160](https://github.com/ANT1OFF/gram/commit/b6b316006b38751c70f77f20a47f31d00592c79f))
* **web:** a finished worker reads Done on the Threads page, and the event sink says when a thread is archived ([#846](https://github.com/ANT1OFF/gram/issues/846)) ([28c1c9e](https://github.com/ANT1OFF/gram/commit/28c1c9e563958e395d33376dfb29d7344a034a5a))
* **web:** a send to a hosted server starts the person's machine there first, and a repository check it can't make says nothing ([#843](https://github.com/ANT1OFF/gram/issues/843)) ([8e1ce16](https://github.com/ANT1OFF/gram/commit/8e1ce160fb11675dc52acee6894de44cb6c2ecc8))
* **web:** a worker's head in the right pane says its step and its repos once, on one line ([#842](https://github.com/ANT1OFF/gram/issues/842)) ([823a75e](https://github.com/ANT1OFF/gram/commit/823a75eeeeaa2dbc509e58d67a0d7ac8eb3ef489))
* **web:** another request where the one shown was starts the ask afresh ([#921](https://github.com/ANT1OFF/gram/issues/921)) ([6e2fc31](https://github.com/ANT1OFF/gram/commit/6e2fc31a9f8fa515cc2ec0963ce04ae21b43704a))
* **web:** Bombadil's titlebar overlap rule counts only drawn controls, with a 360/768/1024 px spec ([#896](https://github.com/ANT1OFF/gram/issues/896)) ([5adc2aa](https://github.com/ANT1OFF/gram/commit/5adc2aa8a19f897325652afbc590cb898b6c6fb4))
* **web:** History's grouping control opens on its first press while the page is too busy to draw ([#834](https://github.com/ANT1OFF/gram/issues/834)) ([733b515](https://github.com/ANT1OFF/gram/commit/733b5155a0641a21bc6b2e18761261b4444221c1))
* **web:** pressing Settings while in Settings adds no history entry ([#883](https://github.com/ANT1OFF/gram/issues/883)) ([4392eb4](https://github.com/ANT1OFF/gram/commit/4392eb411d46e026cc1d1bec7e1558b883b47442))
* **web:** Settings no longer flickers as About loads, a search opens a page, or Settings opens again ([#902](https://github.com/ANT1OFF/gram/issues/902)) ([23a825d](https://github.com/ANT1OFF/gram/commit/23a825d6dfdd78fafebea25e005aea2b5d13d4a8))
* **web:** the diff stays on screen while a newer one is fetched ([#903](https://github.com/ANT1OFF/gram/issues/903)) ([588202d](https://github.com/ANT1OFF/gram/commit/588202dd91d368dc0b0a708fd14a574a55531649))
* **web:** the Folder chip names the folder in use, and Palette comes before Accent ([#848](https://github.com/ANT1OFF/gram/issues/848)) ([093969a](https://github.com/ANT1OFF/gram/commit/093969a3841957c98949f1c9004723d67b6911c6))
* **web:** the title bar folds into its "…" instead of overlapping, at every pane width ([#841](https://github.com/ANT1OFF/gram/issues/841)) ([5823899](https://github.com/ANT1OFF/gram/commit/5823899fbd72f02b2c8ea9e22f531956d8740dd2))
* **web:** the welcome card and Chat · Board no longer flicker as the shell boots ([#899](https://github.com/ANT1OFF/gram/issues/899)) ([7b09ca6](https://github.com/ANT1OFF/gram/commit/7b09ca60e51128d602656fe211f97983cc80e33e))

## [1.32.0](https://github.com/ANT1OFF/gram/compare/v1.31.0...v1.32.0) (2026-11-20)


### Features

* arch-fixes train 3 — hosts say their disk, durable restore debt per machine ([#793](https://github.com/ANT1OFF/gram/issues/793)) ([0e24257](https://github.com/ANT1OFF/gram/commit/0e24257126e3e384a3420c781cbecd83b9190f97))
* arch-fixes train 5 — host steps within budget, disk fence with ways back, open a thread whose saved work is gone ([#820](https://github.com/ANT1OFF/gram/issues/820)) ([9ffdc16](https://github.com/ANT1OFF/gram/commit/9ffdc1670c618f334de7af2ed64156719b62a069))
* forward a local CLI's model calls to a hosted server with the device's sign-in ([#818](https://github.com/ANT1OFF/gram/issues/818)) ([c66b074](https://github.com/ANT1OFF/gram/commit/c66b07459b285b58ea7b83d3ac27878738663b26))
* **profiles:** an orchestrator's profile can start its workspace's memory updates by themselves ([#787](https://github.com/ANT1OFF/gram/issues/787)) ([f974111](https://github.com/ANT1OFF/gram/commit/f97411199b2222fc731bca656013b6ad47bb7194))
* say whose work each Board line is when more than one person's is on it ([#795](https://github.com/ANT1OFF/gram/issues/795)) ([fec765d](https://github.com/ANT1OFF/gram/commit/fec765d44ab131d3b8dbb61cf7a6ce5f97516f3f))
* send work to a hosted workspace from New task, with the live-test fixes and a packaged regression ([#799](https://github.com/ANT1OFF/gram/issues/799)) ([07819d6](https://github.com/ANT1OFF/gram/commit/07819d661f7397561d5a916cfb1b9ee48323c64e))
* **web:** ask the server what it serves, and never call an RPC it lacks ([#790](https://github.com/ANT1OFF/gram/issues/790)) ([b1c655b](https://github.com/ANT1OFF/gram/commit/b1c655b866b6ed470514599c660ea35c7840517f))
* **web:** name a new workspace, on a wider two-column sheet ([#816](https://github.com/ANT1OFF/gram/issues/816)) ([9f1f60a](https://github.com/ANT1OFF/gram/commit/9f1f60abf347e3ec54b315d61d1ab830d35acd64))
* **web:** the worker pane: Workers mode, a worker open beside the chat, its switcher and the sidebar's hand-over ([#822](https://github.com/ANT1OFF/gram/issues/822)) ([d5dd2aa](https://github.com/ANT1OFF/gram/commit/d5dd2aae13b7e83657b160c311979ac4b0140f4a))


### Bug Fixes

* arch-fixes train — WIP lease, restore gate, codex 0.170, deps ([#791](https://github.com/ANT1OFF/gram/issues/791)) ([bffe6e8](https://github.com/ANT1OFF/gram/commit/bffe6e8ddd98b7cb9fa88fd1c1ce5209b4d508d0))
* arch-fixes train 2 — keep work on SIGTERM, lost-machine incident, resume re-asks owed folders ([#792](https://github.com/ANT1OFF/gram/issues/792)) ([599546a](https://github.com/ANT1OFF/gram/commit/599546a8a0c5d2c1134bb59c6ad93f06f55c8301))
* arch-fixes train 4 — restore record gaps, a ref per checkout, long steps as jobs ([#801](https://github.com/ANT1OFF/gram/issues/801)) ([6e66019](https://github.com/ANT1OFF/gram/commit/6e66019820cca42a8d8916651070216c1e1f3f20))
* **ci:** cancel only a closed pull request's own runs, never another's on a reused branch ([#814](https://github.com/ANT1OFF/gram/issues/814)) ([7179a71](https://github.com/ANT1OFF/gram/commit/7179a71b1f0e7c882aec1bf63187d96538c6b13d))
* **desktop:** keep hosted sign-in without lending permission ([#797](https://github.com/ANT1OFF/gram/issues/797)) ([75b533e](https://github.com/ANT1OFF/gram/commit/75b533e0403f3d6f760385406ea6d6f4ad237525))
* **machines:** the WIP keeper keeps after chained short turns and never cuts a keep off ([#789](https://github.com/ANT1OFF/gram/issues/789)) ([bd06e4c](https://github.com/ANT1OFF/gram/commit/bd06e4c878814e9eaeb853529c429469af246da5))
* raise the first-paint budget to 2300 kB ([#819](https://github.com/ANT1OFF/gram/issues/819)) ([2b0de0f](https://github.com/ANT1OFF/gram/commit/2b0de0f299183e6964243ad93379eb20838b2531))
* **security:** a client's message never carries what only the server sets, and endpoint tokens leave the environment ([#798](https://github.com/ANT1OFF/gram/issues/798)) ([a592b62](https://github.com/ANT1OFF/gram/commit/a592b620ba4de09e78bf1a8e14a3e198ba60383f))
* **security:** approval cards show exactly what runs ([#824](https://github.com/ANT1OFF/gram/issues/824)) ([270a4c1](https://github.com/ANT1OFF/gram/commit/270a4c1992c08a5767325d7aca7ca884f7b5a19b))
* **security:** dropped file names never type control characters, and palettes can't inject CSS ([#796](https://github.com/ANT1OFF/gram/issues/796)) ([c4152d7](https://github.com/ANT1OFF/gram/commit/c4152d757dc49d6f382d992d6108e9d9cb9ccab5))
* **security:** joined machines run only an update the publisher signed ([#825](https://github.com/ANT1OFF/gram/issues/825)) ([45b7918](https://github.com/ANT1OFF/gram/commit/45b79186eaf8fe140ae3cabb5b15ebee89699e2b))
* **security:** November scan batch 1 (hosted trust, merge approvals, review bot, folder trust, data folder, previews, markdown, update locks) ([#812](https://github.com/ANT1OFF/gram/issues/812)) ([dcf6247](https://github.com/ANT1OFF/gram/commit/dcf6247145daf860664f3fbf39d4c10df4aac44a))
* **security:** November scan batch 3 (thread readers, gateway redirects, remote sessions and folders, memory labels) ([#826](https://github.com/ANT1OFF/gram/issues/826)) ([1e7b68a](https://github.com/ANT1OFF/gram/commit/1e7b68a03e9b50eccfb5e33447b87b91a2e8d9d0))
* **security:** the desktop app reads its keys through safeStorage alone ([#823](https://github.com/ANT1OFF/gram/issues/823)) ([407f8da](https://github.com/ANT1OFF/gram/commit/407f8da627248e004b4dd58a89bdd2c335e558e6))
* **security:** the packaged Gram runs no script it is handed (RunAsNode off) ([#821](https://github.com/ANT1OFF/gram/issues/821)) ([61e840c](https://github.com/ANT1OFF/gram/commit/61e840c7eadb23ecfd4f8f7e8e78c9f8fefcc85e))
* **server:** draw a message steered into a streaming reply where it was sent ([#817](https://github.com/ANT1OFF/gram/issues/817)) ([8f1a40e](https://github.com/ANT1OFF/gram/commit/8f1a40e228b3e1751ac886af1a0f2a47f004ccde))
* **server:** keep a session waiting for a new disk's resume, log why work wasn't kept, and resume a lost machine's thread from the embedding ([#786](https://github.com/ANT1OFF/gram/issues/786)) ([eb01a7d](https://github.com/ANT1OFF/gram/commit/eb01a7d39a68026a82cadbfe00c6086e5f6f2242))
* **web:** phone-narrow windows get the phone layout, a silent thread feed asks again, and places can start a thread's path ([#828](https://github.com/ANT1OFF/gram/issues/828)) ([f5a1d5e](https://github.com/ANT1OFF/gram/commit/f5a1d5e29cd0e56ba2f1abab9e6cc48113b024de))
* **web:** the worker pane keeps the keys after an inline tool, a clicked tool tab takes them, one PR per worker ([#829](https://github.com/ANT1OFF/gram/issues/829)) ([da55f61](https://github.com/ANT1OFF/gram/commit/da55f61025b06bc50d6e0031c2ef8ef49a9cde69))
* **web:** the worker pane takes the keys, a finished worker is read only, a worker's links open its own tools ([#827](https://github.com/ANT1OFF/gram/issues/827)) ([540a34e](https://github.com/ANT1OFF/gram/commit/540a34e79f15662910f1379885ab66184b6906e2))
* workers read the memory their orchestrator reads; say why a fresh session waits and a usage window has no reading ([#813](https://github.com/ANT1OFF/gram/issues/813)) ([72e01aa](https://github.com/ANT1OFF/gram/commit/72e01aa23344bb7b9ae6c4428965679446328c32))

## [1.31.0](https://github.com/ANT1OFF/gram/compare/v1.30.0...v1.31.0) (2026-11-19)


### Features

* compact idle threads before an embedding host stops the server; a fresh session carries its last exchanges ([#772](https://github.com/ANT1OFF/gram/issues/772)) ([7bb2740](https://github.com/ANT1OFF/gram/commit/7bb2740ac8185554dd4678375fc7658bf1069396))
* **device:** send work to a hosted server, and follow, answer and stop it ([#780](https://github.com/ANT1OFF/gram/issues/780)) ([c0faae8](https://github.com/ANT1OFF/gram/commit/c0faae8c198c9784a391388cea8ff469f9c123c6))
* **embedding:** a thread start can name its permission mode ([#775](https://github.com/ANT1OFF/gram/issues/775)) ([ae7b26a](https://github.com/ANT1OFF/gram/commit/ae7b26ac936e9413ab37385c81a486f26ebd1a16))
* **embedding:** conversations a host's messages come from, a reply out through the event sink, and handing them to workers ([#778](https://github.com/ANT1OFF/gram/issues/778)) ([106bc2b](https://github.com/ANT1OFF/gram/commit/106bc2bf097fec1899af4567e61f7dff334e3a91))
* **embedding:** navigation as a dock, and auto-hide, in MountOptions.defaults; a switcher kept to the title bar ([#719](https://github.com/ANT1OFF/gram/issues/719)) ([901ebe0](https://github.com/ANT1OFF/gram/commit/901ebe02ba2e1ae5fe83425cd6bf41046828369f))
* **embed:** what a new workspace's agents can do in each GitHub repository ([#761](https://github.com/ANT1OFF/gram/issues/761)) ([28f59d0](https://github.com/ANT1OFF/gram/commit/28f59d09b74cd33be2e075c8c51c8c6944cbcba4))
* **embed:** who pays for each model, and a task preview that promises only a move the orchestrator can make ([#756](https://github.com/ANT1OFF/gram/issues/756)) ([e36ed8a](https://github.com/ANT1OFF/gram/commit/e36ed8a31e7b44127b673e6308d885130c331788))
* **first-run:** the form the first-run card opens reads the repositories first, as the card promises ([#764](https://github.com/ANT1OFF/gram/issues/764)) ([c65988a](https://github.com/ANT1OFF/gram/commit/c65988a7d39ab2e25bd12c1533655dc45fb6cc7d))
* **hosted:** bring a thread that moved to a server back to this computer ([#779](https://github.com/ANT1OFF/gram/issues/779)) ([f56431e](https://github.com/ANT1OFF/gram/commit/f56431efb9619fe705f3991e9116725bd8c0b6b6))
* **hosted:** move a thread to a server signed in to, from its menu ([#777](https://github.com/ANT1OFF/gram/issues/777)) ([3d869ec](https://github.com/ANT1OFF/gram/commit/3d869ec37d9d54af723b784c761f6a494e0bd2fa))
* **machines:** keep a worker's work off a lost machine, and resume it from the conversation ([#754](https://github.com/ANT1OFF/gram/issues/754)) ([fbff3db](https://github.com/ANT1OFF/gram/commit/fbff3db3ec68d6cdb13f2ac56b5cdffd87f239b2))
* **machines:** show what a worker's last save held, on its card, its task and its rows ([#759](https://github.com/ANT1OFF/gram/issues/759)) ([9715077](https://github.com/ANT1OFF/gram/commit/9715077b34eee033e9343815f877edd94e311799))
* memory updates on a headless control plane ([#773](https://github.com/ANT1OFF/gram/issues/773)) ([0801b70](https://github.com/ANT1OFF/gram/commit/0801b70053146227d49c58559915bb49f356461b))
* **new-task:** a repository with no workspace opens New workspace, with the task ([#771](https://github.com/ANT1OFF/gram/issues/771)) ([00d25cc](https://github.com/ANT1OFF/gram/commit/00d25cc1f2ab68e721d3baabbf0a14dd8237b5cc))
* **new-task:** say each fact once, in the embedder's noun ([#763](https://github.com/ANT1OFF/gram/issues/763)) ([0ba9b74](https://github.com/ANT1OFF/gram/commit/0ba9b74cae177fa97ff7dc42824d65298dc1c60e))
* **orchestration:** an orchestrator sends a worker to a hosted workspace and follows it ([#781](https://github.com/ANT1OFF/gram/issues/781)) ([0ded996](https://github.com/ANT1OFF/gram/commit/0ded996f2f4aace98c067eebc6712e31f0b12930))
* **orchestration:** start a session fresh on a model it can't carry over to ([#760](https://github.com/ANT1OFF/gram/issues/760)) ([6860126](https://github.com/ANT1OFF/gram/commit/6860126c67b28ab9bb1b6df08bd0a288d8e7ea96))
* **preview:** pick an element on the page to add to your next message ([#757](https://github.com/ANT1OFF/gram/issues/757)) ([5cff87c](https://github.com/ANT1OFF/gram/commit/5cff87c3b627c35e7ffd10fdde47eaf8af1a0770))
* **profiles:** start a workspace's orchestrator from a thread profile, with its workers in folders of their own ([#776](https://github.com/ANT1OFF/gram/issues/776)) ([15c422f](https://github.com/ANT1OFF/gram/commit/15c422f3ac5b7355813fb195c741fa532f15efc6))
* **server:** threads readable by one subject, for embedding hosts ([#748](https://github.com/ANT1OFF/gram/issues/748)) ([e62ee2e](https://github.com/ANT1OFF/gram/commit/e62ee2ef3e2b6912f6a461384707df99650ae0da))
* **transfer:** bring a moved thread in for a person, on their own machine ([#774](https://github.com/ANT1OFF/gram/issues/774)) ([f38468d](https://github.com/ANT1OFF/gram/commit/f38468db642a6586b30e1d6204e208886fac5f72))
* **transfer:** move one thread to another Gram with its edits ([#758](https://github.com/ANT1OFF/gram/issues/758)) ([0d81d1b](https://github.com/ANT1OFF/gram/commit/0d81d1b15018c5ba8dde3b5ae7fcd3337e833748))
* **web:** a worker sent to a server is marked where it is listed, and says so in its view ([#782](https://github.com/ANT1OFF/gram/issues/782)) ([8f20b29](https://github.com/ANT1OFF/gram/commit/8f20b290a69911c5775ccb77013dbd77c2f0ea1a))
* **workspaces:** choose models before starting a workspace ([#750](https://github.com/ANT1OFF/gram/issues/750)) ([270db0d](https://github.com/ANT1OFF/gram/commit/270db0d36f24b5d1bf7af00ab642a29e73088800))


### Bug Fixes

* **appearance:** every palette card renders the palette it shows ([5daa5b1](https://github.com/ANT1OFF/gram/commit/5daa5b116601ff5edd3a9b29eee55750d2652f50))
* **appearance:** every palette card renders the palette it shows ([#751](https://github.com/ANT1OFF/gram/issues/751)) ([5daa5b1](https://github.com/ANT1OFF/gram/commit/5daa5b116601ff5edd3a9b29eee55750d2652f50))
* **autonomy:** say only what each level does, not that branch protection is the only gate ([#768](https://github.com/ANT1OFF/gram/issues/768)) ([d75672c](https://github.com/ANT1OFF/gram/commit/d75672c4a5950bf3796cbc35791d6ae1bfeba5d5))
* **embed:** no switch offer from OpenCode, and the New workspace form in the app's word ([#753](https://github.com/ANT1OFF/gram/issues/753)) ([c3b7c38](https://github.com/ANT1OFF/gram/commit/c3b7c38d05ba66b140daf3324f86f3cd6763525a))
* **first-run:** promise neither a pull request nor a workspace that Set up doesn't make ([#769](https://github.com/ANT1OFF/gram/issues/769)) ([02604d6](https://github.com/ANT1OFF/gram/commit/02604d65d2051c4804ecc188881ad71e61743762))
* **new-task:** say who merges only where it's true, and autonomy once ([#765](https://github.com/ANT1OFF/gram/issues/765)) ([54071cb](https://github.com/ANT1OFF/gram/commit/54071cb31622b1cdab0d81bb63918d1984a9ab9a))
* **orchestrator:** the first minute after Start says nothing it can't know ([#770](https://github.com/ANT1OFF/gram/issues/770)) ([43cebd9](https://github.com/ANT1OFF/gram/commit/43cebd923dc61d054688c8d515b0e77dd7f01cff))
* **palette, usage:** Ctrl+K says what the sidebar says; credits to two places ([#755](https://github.com/ANT1OFF/gram/issues/755)) ([82cf1c5](https://github.com/ANT1OFF/gram/commit/82cf1c5cb7ee57bf8682c1cfa5082b7d68f7c388))
* **shell:** the phone header names New task and New workspace ([#762](https://github.com/ANT1OFF/gram/issues/762)) ([1dca0a9](https://github.com/ANT1OFF/gram/commit/1dca0a9da9a79799471620945f5b5349a5a19187))
* **sidebar:** a solo thread that needs you keeps its whole title ([#752](https://github.com/ANT1OFF/gram/issues/752)) ([1bad3d6](https://github.com/ANT1OFF/gram/commit/1bad3d6835c15bdcf99237146799a48a3914cdc9))
* **sidebar:** a worker's row names its pull request once ([#767](https://github.com/ANT1OFF/gram/issues/767)) ([606c057](https://github.com/ANT1OFF/gram/commit/606c057523ea89f1603aeddd43b66882b7981f53))
* **threads:** an empty workspace list offers its two ways in once ([#766](https://github.com/ANT1OFF/gram/issues/766)) ([ec0f3d7](https://github.com/ANT1OFF/gram/commit/ec0f3d7597cbd6ff3b14ff42fef148c2007ff966))
* **web:** New workspace's repository rights stop reading on a failure, with Retry; the survey is an explicit choice ([#783](https://github.com/ANT1OFF/gram/issues/783)) ([beb8e8a](https://github.com/ANT1OFF/gram/commit/beb8e8a1023c8c1ec52c9768438a547226387c5d))

## [1.30.0](https://github.com/ANT1OFF/gram/compare/v1.29.0...v1.30.0) (2026-11-18)


### Features

* **embedding:** look defaults by name, Petrol palettes, accents, background pictures and sidebar shape ([#692](https://github.com/ANT1OFF/gram/issues/692)) ([8fa52af](https://github.com/ANT1OFF/gram/commit/8fa52afba7639182c24fde6f1f32855e031ffabd))
* **web:** CodeEditor, Diff and ColorField in the embedding kit ([#743](https://github.com/ANT1OFF/gram/issues/743)) ([1075116](https://github.com/ANT1OFF/gram/commit/10751169aa418cd6e6c160e27ace1d5f671b5ced))
* **web:** sidebar waits as glyphs: a run chip, a glyph per wake condition, dated far wakes ([#716](https://github.com/ANT1OFF/gram/issues/716)) ([a558c19](https://github.com/ANT1OFF/gram/commit/a558c194fde9c8971582695e06628fe6fda6afa7))


### Bug Fixes

* **appearance:** remove Petrol from the palette choices while keeping saved selections compatible ([#747](https://github.com/ANT1OFF/gram/pull/747)).
* **machines:** start the person's own machine for a new workspace and wait for its model catalogue ([#738](https://github.com/ANT1OFF/gram/pull/738)).
* **settings:** enable recommended setup on a headless server ([#737](https://github.com/ANT1OFF/gram/pull/737)).
* **approvals:** bind merge approvals to the reviewed head and base ([#733](https://github.com/ANT1OFF/gram/pull/733)).
* **reviews:** keep every line of a reviewer's comment inside its quote ([#728](https://github.com/ANT1OFF/gram/pull/728)).
* **security:** treat a fork's pull-request checkout as untrusted code ([#726](https://github.com/ANT1OFF/gram/pull/726)).
* **hosts:** push work in progress under the host's namespace ([#722](https://github.com/ANT1OFF/gram/pull/722)).
* **machines:** a machine back after a stop opens no session until it is resumed ([#740](https://github.com/ANT1OFF/gram/issues/740)) ([7d705ea](https://github.com/ANT1OFF/gram/commit/7d705ead7288f71f410225fcbeac63ab47b29bc3))
* **machines:** a machine started on another disk can be expected; folders come back a few at once ([#741](https://github.com/ANT1OFF/gram/issues/741)) ([088e90e](https://github.com/ANT1OFF/gram/commit/088e90e031134c6488b14fa474b24ffc4185422f))
* **machines:** a thread's session opens once its own folders are back, not the whole machine's ([#742](https://github.com/ANT1OFF/gram/issues/742)) ([2837895](https://github.com/ANT1OFF/gram/commit/28378951ad9cbda8b600ca0e3f2d18d5a5167115))
* **models:** prefer GPT-6.2 Sol and Astra for subscriptions ([#745](https://github.com/ANT1OFF/gram/issues/745)) ([11e1cd3](https://github.com/ANT1OFF/gram/commit/11e1cd3289711ea45cc0c5583a5fbba10296f6c3))
* **runtime:** a person's Stop ends a limit wait; embedders see the wait ([#744](https://github.com/ANT1OFF/gram/issues/744)) ([3e3ca8c](https://github.com/ANT1OFF/gram/commit/3e3ca8c661f02b0755b50e1a7ab09c2de261292b))
* **gateway:** keep a machine provider's explicit hosted-search opt-out in its gated Codex home ([#746](https://github.com/ANT1OFF/gram/pull/746)).
* **server:** a server with no local user starts no programs, and its program settings are the local app's ([#725](https://github.com/ANT1OFF/gram/issues/725)) ([a985ea9](https://github.com/ANT1OFF/gram/commit/a985ea9ad60abce7f9f7644ba8c34728a8e8a849))
* **server:** fail closed for on-demand hosts with no owner ([#732](https://github.com/ANT1OFF/gram/issues/732)) ([19e6542](https://github.com/ANT1OFF/gram/commit/19e65421d25a5fc9b66d3a5899f9d5f149ce93a6))
* **web:** kit Page puts its actions under the line on a phone that hides the title ([#717](https://github.com/ANT1OFF/gram/issues/717)) ([96c709c](https://github.com/ANT1OFF/gram/commit/96c709c8285acd9a6bb2697f5fa66b90aa0c9ef0))
* **web:** no stray scrollbars in the panel's tab row or a roomy sidebar ([#739](https://github.com/ANT1OFF/gram/issues/739)) ([d937ef1](https://github.com/ANT1OFF/gram/commit/d937ef1e0db2fdff2547a89c488018590af75879))
* **web:** quote PowerShell's curly single quotes in dropped paths ([#724](https://github.com/ANT1OFF/gram/issues/724)) ([c7227ee](https://github.com/ANT1OFF/gram/commit/c7227ee68b622a2a562dc773ecda132995bd866f))

## [1.29.0](https://github.com/ANT1OFF/gram/compare/v1.28.0...v1.29.0) (2026-11-16)


### Features

* **app-tools:** list app tools with MCP annotations from their safety class ([#708](https://github.com/ANT1OFF/gram/issues/708)) ([22c4bad](https://github.com/ANT1OFF/gram/commit/22c4bad606dd18124ffc14f7ddf65fd5af50481c))
* **host:** hosts can keep work in progress under a namespace of their own ([#709](https://github.com/ANT1OFF/gram/issues/709)) ([82b0207](https://github.com/ANT1OFF/gram/commit/82b0207143167d245865cbbfe2383c0e3214bf3d))
* **memory:** memory updates choose what to read, write as they go and stop when they judge they're done ([#698](https://github.com/ANT1OFF/gram/issues/698)) ([122dd61](https://github.com/ANT1OFF/gram/commit/122dd6138b13c76b5461258a2defbc07aa810a97))
* New task goes to an orchestrator or a chat, no worker straight away ([#712](https://github.com/ANT1OFF/gram/issues/712)) ([aad9da0](https://github.com/ANT1OFF/gram/commit/aad9da00fbd503c9c3acd95e0bcfd1d805899489))
* **orchestration:** council reviews and other worker models ([#710](https://github.com/ANT1OFF/gram/issues/710)) ([311a7cc](https://github.com/ANT1OFF/gram/commit/311a7cc14c1def73b2e8821293eb3f30349ae2e5))
* **orchestration:** fresh session with an option to skip saving to memory first ([#711](https://github.com/ANT1OFF/gram/issues/711)) ([a7b4711](https://github.com/ANT1OFF/gram/commit/a7b47118b38415bdbed441095dfd9e5275bfe442))
* steer past an approval card, and one delivery button beside Stop ([#702](https://github.com/ANT1OFF/gram/issues/702)) ([0e469ae](https://github.com/ANT1OFF/gram/commit/0e469ae3aba4e131e384ad3fde36a713e3e58212))
* **themes:** light palettes set the sidebar and title bar a visible step off the page ([#699](https://github.com/ANT1OFF/gram/issues/699)) ([a02d72e](https://github.com/ANT1OFF/gram/commit/a02d72eb98c1d3fe4d67027a985b73999ba3a613))
* **web:** a light kit for pages shown before Gram mounts ([#707](https://github.com/ANT1OFF/gram/issues/707)) ([0b8330a](https://github.com/ANT1OFF/gram/commit/0b8330ac86a191f2df603cefbc2fc19097aa3f58))
* **web:** kit feedback and states: EmptyState, Skeleton, Shimmer, success and warning tones, plain SettingsGroup on phones ([#703](https://github.com/ANT1OFF/gram/issues/703)) ([ef2368a](https://github.com/ANT1OFF/gram/commit/ef2368abf1dd75722ea81133a4157db6083d9d73))
* **web:** kit form controls: Textarea, Checkbox, RadioGroup, described OptionGroup ([#700](https://github.com/ANT1OFF/gram/issues/700)) ([72ca1cc](https://github.com/ANT1OFF/gram/commit/72ca1cc099a1dda346e2f865bd4f247711bef043))
* **web:** kit overlays: Dialog, Sheet and Menu ([#701](https://github.com/ANT1OFF/gram/issues/701)) ([15b45d8](https://github.com/ANT1OFF/gram/commit/15b45d8beca9b5f491379ceeb7cc59ec212f4589))
* **web:** kit rich setting labels, and Page's above slot, heading level and phone title ([#706](https://github.com/ANT1OFF/gram/issues/706)) ([9a1a712](https://github.com/ANT1OFF/gram/commit/9a1a71253eb71102c46a7c27db907ae1e224ce9b))


### Bug Fixes

* **orchestration:** fix non-git claims and full-auto ownership refusals ([#704](https://github.com/ANT1OFF/gram/issues/704)) ([f981be8](https://github.com/ANT1OFF/gram/commit/f981be8fc6ba76887ace2ef7c6e36baeb329874c))

## [1.28.0](https://github.com/ANT1OFF/gram/compare/v1.27.0...v1.28.0) (2026-11-16)


### Features

* **embedding:** a GitHub relay for a headless control plane ([#690](https://github.com/ANT1OFF/gram/issues/690)) ([719ade5](https://github.com/ANT1OFF/gram/commit/719ade5a788f50827458fe872912dd7aae0dcfa7))
* **embedding:** a person's thread started in repositories, and other repositories on its machine ([#683](https://github.com/ANT1OFF/gram/issues/683)) ([c86d52c](https://github.com/ANT1OFF/gram/commit/c86d52c0e0cc6b0d44dc669ba428fa7e29e3300b))
* **embedding:** one Runs on chip for a person's on-demand machine, picks kept as theirs, and starting it again with a change ([#689](https://github.com/ANT1OFF/gram/issues/689)) ([012a5df](https://github.com/ANT1OFF/gram/commit/012a5df4fc4e19f7791846f36467e8fa40f12a25))
* **host:** OpenCode sessions run on joined machines and through a headless Gram ([#672](https://github.com/ANT1OFF/gram/issues/672)) ([25f8c51](https://github.com/ANT1OFF/gram/commit/25f8c516fd1e5265d0922de822b21c04df7423c0))
* **memory:** workers write workspace memory too, from the revision they read ([#677](https://github.com/ANT1OFF/gram/issues/677)) ([1fb1aeb](https://github.com/ANT1OFF/gram/commit/1fb1aebf28a300e3633e9ddcf860d333d57c8caf))
* **new-thread:** other repositories get a worktree of their own on the thread's branch ([#678](https://github.com/ANT1OFF/gram/issues/678)) ([55990d6](https://github.com/ANT1OFF/gram/commit/55990d6ab08d1816e905c0cd0e3e623deaa37cb2))
* **new-thread:** repositories by owner/name, and more than one for a solo thread ([#676](https://github.com/ANT1OFF/gram/issues/676)) ([ebbda8b](https://github.com/ANT1OFF/gram/commit/ebbda8b6920f4d5680dbbee293b57ad6f4eaa294))
* **orchestration:** a worker's row says where its orchestrator put it, and why ([#694](https://github.com/ANT1OFF/gram/issues/694)) ([11d50e8](https://github.com/ANT1OFF/gram/commit/11d50e8b41d55f8b10dafd71feeb53a99e617c2b))
* **orchestration:** intent-first pull requests, weighed reviews, and quick rechecks after a merge ([#680](https://github.com/ANT1OFF/gram/issues/680)) ([b3f659d](https://github.com/ANT1OFF/gram/commit/b3f659d9398df89437330e7869b8abf91d5e9914))
* **orchestration:** list_workers names only the machines a worker may go on ([#687](https://github.com/ANT1OFF/gram/issues/687)) ([29751b8](https://github.com/ANT1OFF/gram/commit/29751b839c4c21c8937f8c23add6f76bedb18d6d))
* **orchestration:** pick the orchestrator's agent and model on New task ([#688](https://github.com/ANT1OFF/gram/issues/688)) ([1b65a62](https://github.com/ANT1OFF/gram/commit/1b65a6285295eb5aabf9dfb30981fbbdc284aa99))
* **orchestration:** search the workspace's own transcripts, and check memory updates before review ([#691](https://github.com/ANT1OFF/gram/issues/691)) ([814844e](https://github.com/ANT1OFF/gram/commit/814844ec9f2645246209b4778ed372446cbc37ce))
* **orchestration:** watch a workspace's default branches after merges ([#681](https://github.com/ANT1OFF/gram/issues/681)) ([95f395f](https://github.com/ANT1OFF/gram/commit/95f395f16c0292ff86049ab7be5140b9e7039cdc))
* **settings:** a toggle for watching the default branch after merges ([#682](https://github.com/ANT1OFF/gram/issues/682)) ([8758446](https://github.com/ANT1OFF/gram/commit/8758446f2bffe8685cacd11faed2059e11228360))
* **web:** say a thread's machine is starting again while a message waits on it ([#695](https://github.com/ANT1OFF/gram/issues/695)) ([388b753](https://github.com/ANT1OFF/gram/commit/388b753030b8e3dc647002da94b12cf6744d26bb))
* **workspaces:** a shared folder each workspace's threads read and write, mirrored to their machines ([#675](https://github.com/ANT1OFF/gram/issues/675)) ([5b9f82b](https://github.com/ANT1OFF/gram/commit/5b9f82b0f5b825761ac69501a3e2ad27970c38f1))
* workers pick machine options by name, a thread reads "delivered" when nothing merged, and queued messages send when a machine joins ([#697](https://github.com/ANT1OFF/gram/issues/697)) ([3afd974](https://github.com/ANT1OFF/gram/commit/3afd9741f89f17571d311fdfc5add3c392e80c6c))


### Bug Fixes

* **host:** compare a clone's stored origin, not the insteadOf-rewritten one ([#684](https://github.com/ANT1OFF/gram/issues/684)) ([198f916](https://github.com/ANT1OFF/gram/commit/198f916f3ad6b76227b727bcfdecf459d3c71035))
* **on-demand:** a ready start whose machine is gone ends, so a new one can start ([#674](https://github.com/ANT1OFF/gram/issues/674)) ([08360f4](https://github.com/ANT1OFF/gram/commit/08360f44d1519bf8e3fc36ec4e3369e9e67da9ae))
* **server:** leave a removed machine's threads queued at boot instead of failing them each start ([#696](https://github.com/ANT1OFF/gram/issues/696)) ([7d56b19](https://github.com/ANT1OFF/gram/commit/7d56b19fc34cd22fde76eba7ecf4a57cd71d6b0d))
* **web:** keep the new-workspace sheet inside its card and read errors as repositories ([#685](https://github.com/ANT1OFF/gram/issues/685)) ([68b6505](https://github.com/ANT1OFF/gram/commit/68b6505189fbe40c3a6bf0348211f8309fed5ede))
* **web:** start card sends only the choices a person changed ([#686](https://github.com/ANT1OFF/gram/issues/686)) ([8967678](https://github.com/ANT1OFF/gram/commit/8967678b61df0d9b12b728687b2c4ecf0544ec67))

## [1.27.0](https://github.com/ANT1OFF/gram/compare/v1.26.0...v1.27.0) (2026-11-15)


### Features

* **codex:** a gated session runs on a machine's own provider when it has no ChatGPT login ([#664](https://github.com/ANT1OFF/gram/issues/664)) ([cc8402a](https://github.com/ANT1OFF/gram/commit/cc8402ae8b2b2d4e0dadf505f8dd71b4a1fab651))
* embedding features from integration/embedding ([#659](https://github.com/ANT1OFF/gram/issues/659)) ([2b5186c](https://github.com/ANT1OFF/gram/commit/2b5186c7aa99a6a4dbfb047fca3406a87579de55))
* embedding features from integration/embedding ([#671](https://github.com/ANT1OFF/gram/issues/671)) ([562cc2e](https://github.com/ANT1OFF/gram/commit/562cc2ef3ea0e8d5b7b7c5051d28eb9923d3c8d0))
* **host:** Codex sessions run on joined machines and through a headless Gram ([#653](https://github.com/ANT1OFF/gram/issues/653)) ([ab8076d](https://github.com/ANT1OFF/gram/commit/ab8076de4e650a50e0ee9f4ada45b3af8dc98c8f))


### Bug Fixes

* **app-tools:** one merge_when_ready card per merge intent, withdrawn when its PR ends ([#657](https://github.com/ANT1OFF/gram/issues/657)) ([854c610](https://github.com/ANT1OFF/gram/commit/854c610128d9fb52ba0ba9d24f4e5c4732deb6d5))
* bring the orchestrator back under its prompt budget ([#667](https://github.com/ANT1OFF/gram/issues/667)) ([7b60187](https://github.com/ANT1OFF/gram/commit/7b60187ea4700dba6071630ef0e7f62ceda65df3))
* **orchestration:** close three merge-ownership races at full autonomy ([#651](https://github.com/ANT1OFF/gram/issues/651)) ([42bdb8f](https://github.com/ANT1OFF/gram/commit/42bdb8ffefa9616a296ed0458ea5c9d9f9facb12))
* scope subscription limit holds to machine logins ([#670](https://github.com/ANT1OFF/gram/issues/670)) ([d2119b5](https://github.com/ANT1OFF/gram/commit/d2119b5d06e2e76b8ba1e1269c347fca61cfc9f8))

### From the embedding branch ([#659](https://github.com/ANT1OFF/gram/issues/659), [#671](https://github.com/ANT1OFF/gram/issues/671))

These came to `main` in two squashed merges, so they are listed by hand. Several are for apps that mount Gram's web app or for hosted deployments; those stay behind the hosted features setting, which is off by default. The branch's own copies of [#653](https://github.com/ANT1OFF/gram/issues/653) and [#664](https://github.com/ANT1OFF/gram/issues/664) are listed above.

#### Features

* a person's message for a thread, and stopping its turn, from the platform ([#650](https://github.com/ANT1OFF/gram/issues/650))
* an orchestrator can give a worker a machine of its own ([#652](https://github.com/ANT1OFF/gram/issues/652))
* tell the host provider when a worker's own machine has no work left ([#658](https://github.com/ANT1OFF/gram/issues/658))
* a delivery chip shows steer, queue and interrupt while an agent works ([#661](https://github.com/ANT1OFF/gram/issues/661))
* an orchestrator can name the environment a worker's own machine starts in ([#662](https://github.com/ANT1OFF/gram/issues/662))
* two-line worker rows in the sidebar ([#669](https://github.com/ANT1OFF/gram/issues/669))

#### Bug Fixes

* new-task route budget to 200 kB ([#656](https://github.com/ANT1OFF/gram/issues/656))
* drop the briefing placeholder that echoed the sent message ([#660](https://github.com/ANT1OFF/gram/issues/660))
* every worker row keeps its agent's mark ([#663](https://github.com/ANT1OFF/gram/issues/663))
* thread route budget to 920 kB ([#666](https://github.com/ANT1OFF/gram/issues/666))

#### Performance

* rerun the benchmarks, fix an OpenCode leak and a slow-link markdown race ([#668](https://github.com/ANT1OFF/gram/issues/668))

## [1.26.0](https://github.com/ANT1OFF/gram/compare/v1.25.0...v1.26.0) (2026-11-15)


### Features

* **orchestration:** a worker the user writes to stays its orchestrator's ([#646](https://github.com/ANT1OFF/gram/issues/646)) ([44a3d28](https://github.com/ANT1OFF/gram/commit/44a3d28e5a710af3924a40c2338b9224e6122a2d))
* **web:** an embedding app can say its machines reach the person's own repositories ([#582](https://github.com/ANT1OFF/gram/issues/582)) ([9841807](https://github.com/ANT1OFF/gram/commit/9841807c487d459c02dc7d4fc9e9ab113fcd2b7d))
* **web:** one calm Board note for a repo that runs no CI ([#634](https://github.com/ANT1OFF/gram/issues/634)) ([76f44c7](https://github.com/ANT1OFF/gram/commit/76f44c78d0ffe78e1a0ceb75b351b6f05bd268eb))


### Bug Fixes

* **orchestration:** guide agents to own a PR instead of asking the user at full auto ([#627](https://github.com/ANT1OFF/gram/issues/627)) ([085f942](https://github.com/ANT1OFF/gram/commit/085f94264c717e6562675a5e756bb01e2955f388))
* **orchestration:** silence review monitors without actionable work ([#617](https://github.com/ANT1OFF/gram/issues/617)) ([d271b81](https://github.com/ANT1OFF/gram/commit/d271b8136b0c8cc46b534a3e78ea50ada12b0f0f))
* **orchestration:** withdraw orphaned worker questions ([#618](https://github.com/ANT1OFF/gram/issues/618)) ([ef84d75](https://github.com/ANT1OFF/gram/commit/ef84d75152bf0b7a2bc2ae14f552bd5b81378967))
* **web:** a raised card's shadow keeps its rounded corners in the transcript ([#642](https://github.com/ANT1OFF/gram/issues/642)) ([52fddd3](https://github.com/ANT1OFF/gram/commit/52fddd336777cc83efce6fc0b8717cfd5f37504d))
* **web:** leave failing checks to their worker, and orphans to the orchestrator ([#628](https://github.com/ANT1OFF/gram/issues/628)) ([2632f41](https://github.com/ANT1OFF/gram/commit/2632f41441433e899d1d26458be2bc7f8065fa1d))

### From the embedding branch ([#649](https://github.com/ANT1OFF/gram/issues/649))

These came to `main` in one squashed merge, so they are listed by hand. Several are for apps that mount Gram's web app or for hosted deployments.

#### Features

* colour scripts embedded in shell commands in their own language ([#621](https://github.com/ANT1OFF/gram/issues/621))
* the embedding app can list the models it serves an agent that cannot list its own ([#622](https://github.com/ANT1OFF/gram/issues/622))
* an embedding app's own Settings, and no orchestrator menu on its pages ([#626](https://github.com/ANT1OFF/gram/issues/626))
* OpenRouter as a gateway kind ([#633](https://github.com/ANT1OFF/gram/issues/633))
* add OpenRouter in Settings by signing in or pasting a key ([#635](https://github.com/ANT1OFF/gram/issues/635))
* know OpenCode as a third agent kind ([#639](https://github.com/ANT1OFF/gram/issues/639))
* an OpenCode adapter on opencode serve ([#640](https://github.com/ANT1OFF/gram/issues/640))
* archive the Claude session with the thread, warn on a hook with no verdict, count hook heartbeats as progress ([#641](https://github.com/ANT1OFF/gram/issues/641))
* useShellLocation's navigate can replace the history entry ([#644](https://github.com/ANT1OFF/gram/issues/644))
* run threads on OpenCode ([#647](https://github.com/ANT1OFF/gram/issues/647))
* a host provider may offer choices before a person's machine starts ([#648](https://github.com/ANT1OFF/gram/issues/648))

#### Bug Fixes

* a worker question's ask is answered once, and credited to who answered it ([#613](https://github.com/ANT1OFF/gram/issues/613))
* a provider's refusal reads as the wait's line, not as a reply ([#624](https://github.com/ANT1OFF/gram/issues/624))
* hold up under a first-in-first-out thread lock ([#636](https://github.com/ANT1OFF/gram/issues/636))
* stepping out of Settings no longer bounces back to its first page ([#638](https://github.com/ANT1OFF/gram/issues/638))
* links open in a new tab when the server is hosted ([#645](https://github.com/ANT1OFF/gram/issues/645))

## [1.25.0](https://github.com/ANT1OFF/gram/compare/v1.24.0...v1.25.0) (2026-11-14)


### Features

* **embedding:** the platform can give a thread a note that wakes it ([#608](https://github.com/ANT1OFF/gram/issues/608)) ([a13694d](https://github.com/ANT1OFF/gram/commit/a13694da931da2c061ce0311f58cf79d9c501a96))
* **orchestration:** record the user's answer from a message, and withdraw a departed worker's questions ([#606](https://github.com/ANT1OFF/gram/issues/606)) ([3629c95](https://github.com/ANT1OFF/gram/commit/3629c952d01e30619467bada88386cd984239c0c))
* **web:** Conversation only is a focused mode that leaves Gram's notices out ([#603](https://github.com/ANT1OFF/gram/issues/603)) ([4bc783a](https://github.com/ANT1OFF/gram/commit/4bc783acd2f622c8354214af8c434cd5387e1720))


### Bug Fixes

* **desktop:** only pass a plain element id into the pinned-pages fixture's script ([#604](https://github.com/ANT1OFF/gram/issues/604)) ([e4852bb](https://github.com/ANT1OFF/gram/commit/e4852bb23829e3f84932c906c59ec9def487ee05))
* **desktop:** use constant scripts for pinned page clicks ([#615](https://github.com/ANT1OFF/gram/issues/615)) ([810011f](https://github.com/ANT1OFF/gram/commit/810011fadb5bfd60af7c90cecef3c4a32a60ee96))
* **embedding:** tell the agent to pass a host's refusal on as given ([#607](https://github.com/ANT1OFF/gram/issues/607)) ([b195a94](https://github.com/ANT1OFF/gram/commit/b195a94e06dac61363b89405a8349e627cc50b5d))
* **orchestration:** let a worker withdraw its question and its orchestrator close it ([#601](https://github.com/ANT1OFF/gram/issues/601)) ([3212268](https://github.com/ANT1OFF/gram/commit/321226875caa35f873a1cfcd7c069001e9aeb2be))
* **web:** restore entry budget and prevent accidental sidebar peeks ([#616](https://github.com/ANT1OFF/gram/issues/616)) ([f3561db](https://github.com/ANT1OFF/gram/commit/f3561db858757769e08964a1ceed8d73e9f6d0d3))

### From the embedding branch ([#612](https://github.com/ANT1OFF/gram/issues/612))

These came to `main` in one squashed merge, so they are listed by hand. Many are for apps that mount Gram's web app or for hosted deployments; the hosted features sit behind one setting that is off by default.

#### Features

* one setting for the hosted features, off by default ([#385](https://github.com/ANT1OFF/gram/issues/385))
* a headless control plane that runs every thread on a joined machine ([#403](https://github.com/ANT1OFF/gram/issues/403))
* provisioned hosts, registered by key and dialling a TLS listener ([#400](https://github.com/ANT1OFF/gram/issues/400))
* start a thread from a supplied profile, behind the hosted features setting ([#395](https://github.com/ANT1OFF/gram/issues/395))
* ready a host to stop, its work in progress kept on a hidden ref ([#386](https://github.com/ANT1OFF/gram/issues/386))
* move a workspace from one server to another ([#399](https://github.com/ANT1OFF/gram/issues/399))
* a thread profile's workplace can be repositories ([#404](https://github.com/ANT1OFF/gram/issues/404))
* sign-in through a fronting proxy, with actors and read-only viewers ([#391](https://github.com/ANT1OFF/gram/issues/391))
* publish Gram's core as registry packages and images from main ([#387](https://github.com/ANT1OFF/gram/issues/387))
* decision hook and event sink for an embedding deployment ([#394](https://github.com/ANT1OFF/gram/issues/394))
* pushed repository events, an outside scheduler, supplied settings and an object store for an embedding platform ([#388](https://github.com/ANT1OFF/gram/issues/388))
* stop a joined machine with its disk kept, and resume its threads on a new host ([#405](https://github.com/ANT1OFF/gram/issues/405))
* name the signed-in person to the decision hook ([#408](https://github.com/ANT1OFF/gram/issues/408))
* a fronting platform's own statement for hosts and workspace moves ([#409](https://github.com/ANT1OFF/gram/issues/409))
* a headless control plane places a profile thread on a joined machine ([#410](https://github.com/ANT1OFF/gram/issues/410))
* the event sink says who answered a card and how ([#411](https://github.com/ANT1OFF/gram/issues/411))
* device contracts and the core a lent machine checks with ([#401](https://github.com/ANT1OFF/gram/issues/401))
* mount the web app whole in another app, with added pages, navigation and a switcher ([#412](https://github.com/ANT1OFF/gram/issues/412))
* the embeddable web app exports Gram's controls and its theme's names ([#417](https://github.com/ANT1OFF/gram/issues/417))
* joined machines on different releases keep working, held by a test ([#418](https://github.com/ANT1OFF/gram/issues/418))
* a profile thread can take the id its caller made ([#419](https://github.com/ANT1OFF/gram/issues/419))
* publish the embeddable web app beside the core packages ([#420](https://github.com/ANT1OFF/gram/issues/420))
* the event sink says who started a thread, which turn a reading is of, and what is open ([#422](https://github.com/ANT1OFF/gram/issues/422))
* the command runner, grant list, ask limits and local log of a lent machine ([#414](https://github.com/ANT1OFF/gram/issues/414))
* the gate, serving and dial of a lent machine ([#423](https://github.com/ANT1OFF/gram/issues/423))
* sign a device in to a hosted server ([#428](https://github.com/ANT1OFF/gram/issues/428))
* lend this machine to a hosted server's workspaces ([#429](https://github.com/ANT1OFF/gram/issues/429))
* the ask window for a lent machine ([#430](https://github.com/ANT1OFF/gram/issues/430))
* answer a card over HTTP behind a fronting proxy, and carry its signed request as proof ([#436](https://github.com/ANT1OFF/gram/issues/436))
* the personal device whole: sign-in, lending, resume, pause and presence ([#435](https://github.com/ANT1OFF/gram/issues/435))
* install the personal device in the desktop app behind the hosted features setting ([#438](https://github.com/ANT1OFF/gram/issues/438))
* lend this computer from Settings, with each decision in a dialog the app draws ([#441](https://github.com/ANT1OFF/gram/issues/441))
* a fronting platform's own service starts a profile thread on a machine it names ([#448](https://github.com/ANT1OFF/gram/issues/448))
* list what hosted workspaces asked of this computer in Settings ([#453](https://github.com/ANT1OFF/gram/issues/453))
* an embedding app can keep the right panel to threads in a repository ([#465](https://github.com/ANT1OFF/gram/issues/465))
* an embedder can move a thread onto another machine once its own is gone ([#477](https://github.com/ANT1OFF/gram/issues/477))
* an embedder can provision hosts on demand, one person's each ([#475](https://github.com/ANT1OFF/gram/issues/475))
* a headless server lists each person's own machine's models, and an embedding app can narrow the list ([#493](https://github.com/ANT1OFF/gram/issues/493))
* a phone thread names its panels under its title ([#524](https://github.com/ANT1OFF/gram/issues/524))
* the Board names each stage under its bar, and a path bar names Memory ([#529](https://github.com/ANT1OFF/gram/issues/529))
* list_threads says which thread is an orchestrator or a worker; the phone's New hint names @ ([#534](https://github.com/ANT1OFF/gram/issues/534))
* an embedding app can give the in-memory server threads, and keep its own threads off the page of every thread ([#535](https://github.com/ANT1OFF/gram/issues/535))
* a message from a thread the embedding app shows in a place of its own names that place ([#537](https://github.com/ANT1OFF/gram/issues/537))
* a worker an orchestrator starts on another thread's ask names the thread that asked ([#542](https://github.com/ANT1OFF/gram/issues/542))
* a workspace's places are one segmented control, named on a phone too, and the Board's finished toggle says what it does ([#543](https://github.com/ANT1OFF/gram/issues/543))
* the event sink can carry each thread's messages ([#570](https://github.com/ANT1OFF/gram/issues/570))
* copy an output on another machine to the object store ([#571](https://github.com/ANT1OFF/gram/issues/571))
* each person keeps their own pane grid, saved beside the shared settings ([#569](https://github.com/ANT1OFF/gram/issues/569))
* the event sink sends the messages stored before it was sent any ([#579](https://github.com/ANT1OFF/gram/issues/579))
* Waiting on you names the person each item waits on ([#580](https://github.com/ANT1OFF/gram/issues/580))
* a thread's work in progress follows it to a replaced machine ([#574](https://github.com/ANT1OFF/gram/issues/574))
* a thread from a profile can be started before its machine ([#586](https://github.com/ANT1OFF/gram/issues/586))
* **embedding:** an ask's opening carries its questions or its plan ([#595](https://github.com/ANT1OFF/gram/issues/595))
* **embedding:** a worker's question waiting on the user is an ask the receiver can answer ([#611](https://github.com/ANT1OFF/gram/issues/611))
* **server:** read the decision hook's and event sink's token from a file ([#421](https://github.com/ANT1OFF/gram/issues/421))
* **web:** the compact sidebar is a quiet strip that opens the sidebar on hover ([#466](https://github.com/ANT1OFF/gram/issues/466))
* **web:** an embedding app can word the page of every thread and choose what New starts ([#471](https://github.com/ANT1OFF/gram/issues/471))
* **web:** an embedding app can draw its own card under its own tools' calls ([#473](https://github.com/ANT1OFF/gram/issues/473))
* **web:** an embedding app can put a thread inside its own page ([#474](https://github.com/ANT1OFF/gram/issues/474))
* **web:** an embedding app can name the browser tab ([#478](https://github.com/ANT1OFF/gram/issues/478))
* **web:** a person with no machine can start one where the deployment provides them ([#476](https://github.com/ANT1OFF/gram/issues/476))
* **web:** an embedding app can put a thread's working panels inside its own page ([#489](https://github.com/ANT1OFF/gram/issues/489))
* **web:** an embedding app can name the kinds of thread on the Threads page ([#494](https://github.com/ANT1OFF/gram/issues/494))
* **web:** an embedding app's navigation row can stay marked at other paths ([#500](https://github.com/ANT1OFF/gram/issues/500))
* **web:** an embedding app can word an embedded thread's prompt box ([#501](https://github.com/ANT1OFF/gram/issues/501))
* **web:** an embedding app's word for a solo thread also names it in the New form and a thread's header ([#505](https://github.com/ANT1OFF/gram/issues/505))
* **web:** an agent's mark wears its provider's colour, and the orchestrator's glyph an accent ([#508](https://github.com/ANT1OFF/gram/issues/508))
* **web:** an embedding app narrows and words the New form's Who does it ([#511](https://github.com/ANT1OFF/gram/issues/511))
* **web:** an embedding app has the title bar start as a path on a thread, a Board and the New form ([#512](https://github.com/ANT1OFF/gram/issues/512))
* **web:** the current page's glyph in an embedding app's navigation takes the accent ([#516](https://github.com/ANT1OFF/gram/issues/516))
* **web:** the Board is a grid; the Lanes layout is removed ([#518](https://github.com/ANT1OFF/gram/issues/518))
* **web:** the page of every thread narrows to what needs you or what is running ([#520](https://github.com/ANT1OFF/gram/issues/520))
* **web:** a workspace takes a colour of the user's choice from its row menu ([#523](https://github.com/ANT1OFF/gram/issues/523))
* **web:** collapsible navigation groups, and a sidebar peek an embedder can turn off ([#546](https://github.com/ANT1OFF/gram/issues/546))
* **web:** a turn's trace, in place of the conversation ([#547](https://github.com/ANT1OFF/gram/issues/547))
* **web:** on a phone an open panel keeps the chat's row of tabs, a threads row leads with its state's dot, and a days-long check counts days ([#552](https://github.com/ANT1OFF/gram/issues/552))
* **web:** a list of workspaces on the Threads page for embedders, and a sheet that moves a workspace to a server ([#549](https://github.com/ANT1OFF/gram/issues/549))
* **web:** Discover and Tidy up show as a short card in the chat, and an artifact's card fits a phone ([#554](https://github.com/ANT1OFF/gram/issues/554))
* **web:** an embedding page can give the app its own theme ([#548](https://github.com/ANT1OFF/gram/issues/548))
* **web:** a written file's card shows its whole name and where it sits, and says Preview ([#561](https://github.com/ANT1OFF/gram/issues/561))
* **web:** an embedding app can list the repositories Add repository offers, grouped by owner ([#568](https://github.com/ANT1OFF/gram/issues/568))
* **web:** the phone menu's person button names them and says Settings ([#577](https://github.com/ANT1OFF/gram/issues/577))
* **web:** a thread that waits for its machine says so, keeps the first message and offers Try again ([#591](https://github.com/ANT1OFF/gram/issues/591))

#### Bug Fixes

* a headless server reports no setup problems for tools it never looked for ([#469](https://github.com/ANT1OFF/gram/issues/469))
* the New form's prompt hint is one sentence on a phone ([#530](https://github.com/ANT1OFF/gram/issues/530))
* a phone's header puts a thread of the embedding app's own place under that place's name ([#538](https://github.com/ANT1OFF/gram/issues/538))
* on a narrow screen the asker of a worker's brief takes its own line instead of overlapping the delivery word ([#545](https://github.com/ANT1OFF/gram/issues/545))
* a workspace's Memory keeps the path bar and its places, and drops the title row they already say ([#551](https://github.com/ANT1OFF/gram/issues/551))
* on a phone a finished Board card says how it ended once, newest first, and Memory's empty Decisions says so in plain words ([#556](https://github.com/ANT1OFF/gram/issues/556))
* Memory's Decisions and History read in its column, and on a phone its tab row fades where it scrolls on ([#562](https://github.com/ANT1OFF/gram/issues/562))
* keep an embedding app's home at / instead of jumping to the server's last focused thread ([#558](https://github.com/ANT1OFF/gram/issues/558))
* give a thread's new session its recent turns when its agent's conversation is gone ([#563](https://github.com/ANT1OFF/gram/issues/563))
* a headless server files a cloned repository's origin for its machine to clone ([#566](https://github.com/ANT1OFF/gram/issues/566))
* long plain text keeps its start in a message event, and a copy from another machine comes in time, whole, and again after it failed ([#589](https://github.com/ANT1OFF/gram/issues/589))
* a person's work goes only on their own machine where hosts start on demand; a host for threads placed by name is never a default ([#588](https://github.com/ANT1OFF/gram/issues/588))
* **embedding:** a worker question's ask is answered once, and credited to who answered it ([#613](https://github.com/ANT1OFF/gram/issues/613))
* **persistence:** upgrade a 1.24.0 database, whose 0009 was user_messages ([#612](https://github.com/ANT1OFF/gram/issues/612))
* **server:** the embedding token opens its paths when sign-in is fronted ([#415](https://github.com/ANT1OFF/gram/issues/415))
* **server:** a profile thread placed on a machine clones only on that machine ([#517](https://github.com/ANT1OFF/gram/issues/517))
* **web:** let embedders renew a rejected session ([#472](https://github.com/ANT1OFF/gram/issues/472))
* **web:** a hidden tab's late timers no longer drop its RPC socket ([#479](https://github.com/ANT1OFF/gram/issues/479))
* **web:** the phone menu's foot is a bar of its own, and Since you left has a rule under it ([#491](https://github.com/ANT1OFF/gram/issues/491))
* **web:** a thread come to in a narrow window opens on its conversation, and the shell has a skip link ([#496](https://github.com/ANT1OFF/gram/issues/496))
* **web:** a page's heading is not said twice under a title bar that names it, and a long model note wraps ([#499](https://github.com/ANT1OFF/gram/issues/499))
* **web:** an approval card says what the step is for before its input ([#502](https://github.com/ANT1OFF/gram/issues/502))
* **web:** the New form's button says Start for an embedding app with its own word for a solo thread ([#506](https://github.com/ANT1OFF/gram/issues/506))
* **web:** the New form's button says Start agent for an embedding app with its own word for a solo thread ([#509](https://github.com/ANT1OFF/gram/issues/509))
* **web:** on a phone the list of threads keeps its lists and New task on one row, and a worker's take-over line wraps instead of being cut ([#555](https://github.com/ANT1OFF/gram/issues/555))
* **web:** links meet the text floor in dark, a disabled button reads as disabled, and the skip link has its target ([#557](https://github.com/ANT1OFF/gram/issues/557))
* **web:** a row waiting for approval names the tool and the wait, and a pull request's folded reviewers line shows its facts uncut ([#559](https://github.com/ANT1OFF/gram/issues/559))
* **web:** warning words hold the text floor on their own tint, and the person's message has a fill of its own in light ([#567](https://github.com/ANT1OFF/gram/issues/567))
* **web:** the switcher's solo threads stay inside the menu, Settings folds its list on a phone when mounted, and option tracks fit their choices ([#565](https://github.com/ANT1OFF/gram/issues/565))
* **web:** on a phone Settings keeps its picker and search on one row and a workspace's row fits, and Current orchestrator is a row of its card ([#572](https://github.com/ANT1OFF/gram/issues/572))
* **web:** a chosen filter, a segment, a chip and inline code show their fill in light ([#573](https://github.com/ANT1OFF/gram/issues/573))
* **web:** the Diff toolbar keeps to two rows in a narrow panel ([#575](https://github.com/ANT1OFF/gram/issues/575))
* **web:** the phone menu's theme row lines up with its neighbours and its track shows in dark ([#583](https://github.com/ANT1OFF/gram/issues/583))
* **web:** a pull request's failing checks come first with Inspect in their row, and a trace names the step that waits on approval ([#581](https://github.com/ANT1OFF/gram/issues/581))
* **web:** an embedding app's Tailwind build writes the package's classes again, so the two share one order ([#576](https://github.com/ANT1OFF/gram/issues/576))
* **web:** Try again is asked once per thread, and comes back when the wait never begins again ([#594](https://github.com/ANT1OFF/gram/issues/594))

#### Performance Improvements

* **web:** keep the move-to-server sheet and the peek sheet's body off the first paint ([#560](https://github.com/ANT1OFF/gram/issues/560))

## [1.24.0](https://github.com/ANT1OFF/gram/compare/v1.23.0...v1.24.0) (2026-11-14)


### Features

* agents propose MCP servers, added only on the user's approval ([#514](https://github.com/ANT1OFF/gram/issues/514)) ([fca60b6](https://github.com/ANT1OFF/gram/commit/fca60b6be7a52c9be029dd8dad27bb55092ebdf2))
* choose which surfaces Codex computer use reaches ([#528](https://github.com/ANT1OFF/gram/issues/528)) ([c799c63](https://github.com/ANT1OFF/gram/commit/c799c63c32d7af3399dff56e3a34314eb4681e8c))
* let a lent browser ask before each action ([#541](https://github.com/ANT1OFF/gram/issues/541)) ([4077399](https://github.com/ANT1OFF/gram/commit/4077399ac1164a989a62e71ffabfc26f8cabdd9e))
* let a workspace limit a lent browser to its own sites and apps ([#536](https://github.com/ANT1OFF/gram/issues/536)) ([93e7899](https://github.com/ANT1OFF/gram/commit/93e7899e4a329f750ddd0f6dd953de6ba5db49f6))
* let agents browse on the server without the desktop app ([#544](https://github.com/ANT1OFF/gram/issues/544)) ([011c01c](https://github.com/ANT1OFF/gram/commit/011c01c5e1feb4cce549fd48f3e10af8c500a757))
* limit a lent browser to listed sites and Mac apps ([#531](https://github.com/ANT1OFF/gram/issues/531)) ([5b93938](https://github.com/ANT1OFF/gram/commit/5b939381ad7c63b68ce17a743311c09c4b4f00ac))
* **orchestration:** a digest says when it lands in the middle of the user's conversation ([#593](https://github.com/ANT1OFF/gram/issues/593)) ([64155c5](https://github.com/ANT1OFF/gram/commit/64155c58b4623ffcfb9850df91e61c017268882e))
* **orchestration:** autonomy decides only code and GitHub, and how an orchestrator talks to the user ([#590](https://github.com/ANT1OFF/gram/issues/590)) ([8c8174b](https://github.com/ANT1OFF/gram/commit/8c8174b37ddcb108a8adb4e5a29d7a305998392a))
* pass on the user's answer from the record, and one notification for asks that wait together ([#587](https://github.com/ANT1OFF/gram/issues/587)) ([8d74ac2](https://github.com/ANT1OFF/gram/commit/8d74ac24fad133e35b680890345f037406f27ea6))
* say when a lent browser isn't ready ([#519](https://github.com/ANT1OFF/gram/issues/519)) ([cf80610](https://github.com/ANT1OFF/gram/commit/cf80610a50e7aec4620b9dd4329a8e67bb7e4720))
* watch and drive the server's browser from the Preview tab ([#550](https://github.com/ANT1OFF/gram/issues/550)) ([a538963](https://github.com/ANT1OFF/gram/commit/a538963d08a6287c66135827e6c78f144087d9c7))
* **web:** browser asks say what they would do in words, and the browser chip says "held back" ([#585](https://github.com/ANT1OFF/gram/issues/585)) ([a7dc72c](https://github.com/ANT1OFF/gram/commit/a7dc72c8503beeea0bc9e73868164195327764b3))
* **web:** Conversation only keeps the images a tool call returned, and has a shortcut ([#597](https://github.com/ANT1OFF/gram/issues/597)) ([153f8e7](https://github.com/ANT1OFF/gram/commit/153f8e76aa932229f6d03e026cc71f3bb5a8d219))
* **web:** Conversation only, a switch that takes tool calls and reasoning out of every transcript ([#592](https://github.com/ANT1OFF/gram/issues/592)) ([eea13dd](https://github.com/ANT1OFF/gram/commit/eea13dd3df3b75206810bebe8e0373e708c8cba7))
* **web:** the server's page says who drives in one line, with a worded Hand back ([#584](https://github.com/ANT1OFF/gram/issues/584)) ([bb44eff](https://github.com/ANT1OFF/gram/commit/bb44effed29f6693b0deff0d8703e61a990e971f))


### Bug Fixes

* a window whose launch cookie was lost reloads onto the running server ([#532](https://github.com/ANT1OFF/gram/issues/532)) ([5225592](https://github.com/ANT1OFF/gram/commit/522559259884fc4b68fc9c3c543679cca063bd31))
* keep a joined machine connected through a stall of a few seconds ([#533](https://github.com/ANT1OFF/gram/issues/533)) ([9e94333](https://github.com/ANT1OFF/gram/commit/9e9433356bb64b8473f036c7fb1ef47f115d7a97))
* keep a thread edit made while a one-flag clear was in flight ([#540](https://github.com/ANT1OFF/gram/issues/540)) ([d89fb79](https://github.com/ANT1OFF/gram/commit/d89fb7944a5ad3afa7c8dd8a2ef7f21e245daaee))
* keep an embedding app's home at / instead of jumping to the server's last focused thread ([#553](https://github.com/ANT1OFF/gram/issues/553)) ([6d3468d](https://github.com/ANT1OFF/gram/commit/6d3468de5387d7ae15f9779f668eb087e0011e97))
* **web:** Your browser nests what Codex computer use reaches under its switch, and the allowed lists' examples no longer repeat an entry ([#578](https://github.com/ANT1OFF/gram/issues/578)) ([25e8e0d](https://github.com/ANT1OFF/gram/commit/25e8e0dd6eb7d0d820ae0fab111aec9ee1abeebe))


### Performance Improvements

* read only the user messages each caller needs ([#539](https://github.com/ANT1OFF/gram/issues/539)) ([f5dd278](https://github.com/ANT1OFF/gram/commit/f5dd278e04a22fef6e1f517951596bab578be7fa))

## [1.23.0](https://github.com/ANT1OFF/gram/compare/v1.22.0...v1.23.0) (2026-11-13)


### Features

* a broken keybindings.json or scripts.json keeps the last good version ([#483](https://github.com/ANT1OFF/gram/issues/483)) ([06c2e87](https://github.com/ANT1OFF/gram/commit/06c2e879b9835ac73ab6cbe1186a63384cbc1af9))
* bring a thread's terminal back after a restart, under its old screen ([#482](https://github.com/ANT1OFF/gram/issues/482)) ([ecea3e0](https://github.com/ANT1OFF/gram/commit/ecea3e03b9e5736032df9e3260f7dd8993a89ef0))
* fold superseded models under Legacy models in the model picker ([#490](https://github.com/ANT1OFF/gram/issues/490)) ([f591f02](https://github.com/ANT1OFF/gram/commit/f591f02a678cb410537b78c7a4103ad10876e169))
* keep agents running after Gram quits (opt-in), and take them up again on reopen ([#492](https://github.com/ANT1OFF/gram/issues/492)) ([a354251](https://github.com/ANT1OFF/gram/commit/a354251642d099e1054fb3bd466aa4ae7413c558))
* pin a page an agent drafted, in a session of its own ([#503](https://github.com/ANT1OFF/gram/issues/503)) ([9a72c01](https://github.com/ANT1OFF/gram/commit/9a72c0113ab23913828303ed8dd9cda807a2fc75))
* show MCP permission prompts as approval cards in Codex and Claude threads ([#515](https://github.com/ANT1OFF/gram/issues/515)) ([6bcb814](https://github.com/ANT1OFF/gram/commit/6bcb8149ba65f7875238645a68bbbd0e4885f3e0))
* show which machine a thread runs on, wherever it is listed ([#497](https://github.com/ANT1OFF/gram/issues/497)) ([71da823](https://github.com/ANT1OFF/gram/commit/71da823353d74a1c4d69fcf02109c51ea32a4548))
* the built-in browser opens any web page ([#481](https://github.com/ANT1OFF/gram/issues/481)) ([6627dc8](https://github.com/ANT1OFF/gram/commit/6627dc8f80067ae154c3061e40e98306d6bf4c71))
* write an agent guide (AGENTS.md) into Gram's data folder at every start ([#486](https://github.com/ANT1OFF/gram/issues/486)) ([14a73bc](https://github.com/ANT1OFF/gram/commit/14a73bc11428753020576b88052c641ed3c7190b))


### Bug Fixes

* name worker models through the agent's model catalogue ([#484](https://github.com/ANT1OFF/gram/issues/484)) ([f9c897b](https://github.com/ANT1OFF/gram/commit/f9c897b8bf380130fcbac421a1a0ded40179ffe7))
* tune role prompts and two tool descriptions from a prompt audit ([#485](https://github.com/ANT1OFF/gram/issues/485)) ([1c4ca40](https://github.com/ANT1OFF/gram/commit/1c4ca408903dbfb4430bf3832063993549745272))


### Performance Improvements

* a headline benchmark, and compressed files and socket for phones and slow links ([#495](https://github.com/ANT1OFF/gram/issues/495)) ([d2d3ce2](https://github.com/ANT1OFF/gram/commit/d2d3ce2eb400f588588d6824bb76a39cdcc1524e))
* faster reconnect and slow-link launch, packages in a file that survives updates ([#498](https://github.com/ANT1OFF/gram/issues/498)) ([33921cb](https://github.com/ANT1OFF/gram/commit/33921cb254ad560cab04e0668cbae50c732e50dd))
* **git:** ask origin for the base branch it has first ([#507](https://github.com/ANT1OFF/gram/issues/507)) ([f1ad392](https://github.com/ANT1OFF/gram/commit/f1ad392f93d1aab7659dcbc2fda7a34a7da17d02))
* redial when the network returns; streaming, scrolling, approvals, worker start and outages in the benchmark; route budgets ([#504](https://github.com/ANT1OFF/gram/issues/504)) ([d562732](https://github.com/ANT1OFF/gram/commit/d5627320bda5ed8ddad27cfc94896ede7f44d9b6))
* **web:** load a Settings page's sections with the page, not with the page list ([#513](https://github.com/ANT1OFF/gram/issues/513)) ([8f34973](https://github.com/ANT1OFF/gram/commit/8f34973b54d7991bc6b7ba39812466fed1e2e859))

## [1.22.0](https://github.com/ANT1OFF/gram/compare/v1.21.0...v1.22.0) (2026-11-12)


### Features

* dismiss a document chip above the composer ([#468](https://github.com/ANT1OFF/gram/issues/468)) ([7931e39](https://github.com/ANT1OFF/gram/commit/7931e3964d8f38ca992d6bd7f83ac3b6dd7abd60))
* lend a thread your own browser (Claude in Chrome, Codex computer use) ([#470](https://github.com/ANT1OFF/gram/issues/470)) ([e4ad41a](https://github.com/ANT1OFF/gram/commit/e4ad41ab1dac5df98024648525119466c7432f7d))
* the Inbox is one dialog in every mode ([#467](https://github.com/ANT1OFF/gram/issues/467)) ([89e7ffa](https://github.com/ANT1OFF/gram/commit/89e7ffae17e69e7773efe78ee0d8c466e7d177f9))


### Bug Fixes

* await device restoration and worker wrap-ups in tests ([#457](https://github.com/ANT1OFF/gram/issues/457)) ([fbbe2a4](https://github.com/ANT1OFF/gram/commit/fbbe2a44482b31cb7fcda84947500c653875e710))

## [1.21.0](https://github.com/ANT1OFF/gram/compare/v1.20.0...v1.21.0) (2026-11-11)


### Features

* a provisioned host's operator can allow Claude Code's key auth, and lent-computer requests in Settings ([#456](https://github.com/ANT1OFF/gram/issues/456)) ([b3b18de](https://github.com/ANT1OFF/gram/commit/b3b18ded377370dd8a4c8977043beb25edaabcb4))
* Continue in… for threads and workers ([#449](https://github.com/ANT1OFF/gram/issues/449)) ([9b2fadb](https://github.com/ANT1OFF/gram/commit/9b2fadb8f4d7c88b2e926a9fb59572f11c657513))
* profile threads started by a fronting platform, lending from Settings, and embedding shell pieces ([#452](https://github.com/ANT1OFF/gram/issues/452)) ([26f7f78](https://github.com/ANT1OFF/gram/commit/26f7f78e5bd51ceb92384923e233c7fd7b631d7f))
* the orchestrator's switch carries a note and recent turns ([#451](https://github.com/ANT1OFF/gram/issues/451)) ([1c341a3](https://github.com/ANT1OFF/gram/commit/1c341a31f7743b5a9b7b50e3b2ee7d1a82914c0e))

## [1.20.0](https://github.com/ANT1OFF/gram/compare/v1.19.0...v1.20.0) (2026-11-11)


### Features

* embedding and hosting Gram's core, behind the hosted features setting ([#440](https://github.com/ANT1OFF/gram/issues/440)) ([64ab8c0](https://github.com/ANT1OFF/gram/commit/64ab8c050b9990ad87883153c0c42004b484d72f))
* Gram's own messages steer into a running turn by default ([#407](https://github.com/ANT1OFF/gram/issues/407)) ([88def10](https://github.com/ANT1OFF/gram/commit/88def107aed9dc8ddce44d82b742e930aa2e5cc2))
* show the model's name on the composer chip and an icon for each mode ([#397](https://github.com/ANT1OFF/gram/issues/397)) ([bf6ba1e](https://github.com/ANT1OFF/gram/commit/bf6ba1efb8a01a54fc8a36cdb62d8486bf828073))
* sidebar waits fit as a glyph and the PR number, words on hover ([#402](https://github.com/ANT1OFF/gram/issues/402)) ([9a14f21](https://github.com/ANT1OFF/gram/commit/9a14f218ade5ed5d1d60ccd88c411cd1fec56f18))
* the handoff for a switched thread ([#433](https://github.com/ANT1OFF/gram/issues/433)) ([2a51891](https://github.com/ANT1OFF/gram/commit/2a518918f3ed7d553b5c895090b2ab5c6786c714))
* What's New lists what changed in the recommended models ([#381](https://github.com/ANT1OFF/gram/issues/381)) ([385a518](https://github.com/ANT1OFF/gram/commit/385a518735f5f46a8194b00f4a7e96eca982694b))


### Bug Fixes

* calculate routine sleeps when timer fibers start ([#393](https://github.com/ANT1OFF/gram/issues/393)) ([c548a4b](https://github.com/ANT1OFF/gram/commit/c548a4bd98defeca303149dd6c4470a630347b13))
* dev-servers test binds a free port ([#437](https://github.com/ANT1OFF/gram/issues/437)) ([2ce8e32](https://github.com/ANT1OFF/gram/commit/2ce8e320f332f4046d6170d5790d82f3e116ece1))
* device log test builds its long log without 20,000 appends ([#447](https://github.com/ANT1OFF/gram/issues/447)) ([8778535](https://github.com/ANT1OFF/gram/commit/87785357bf462f2b420f8e330dec5a44b0ae5b09))
* refuse a cross-harness model in setModel ([#390](https://github.com/ANT1OFF/gram/issues/390)) ([0b21fad](https://github.com/ANT1OFF/gram/commit/0b21fad0703f299a2ca6bc15e8bc97984e937d61))
* refuse a steer into a thread whose folder is gone ([#382](https://github.com/ANT1OFF/gram/issues/382)) ([baab263](https://github.com/ANT1OFF/gram/commit/baab263e7bc4e4dd799e85e009afddb84855de77))
* retry a refused update stop once by itself, showing its progress ([#398](https://github.com/ANT1OFF/gram/issues/398)) ([eb26d27](https://github.com/ANT1OFF/gram/commit/eb26d279a813e7dc09369c5c2d2d57373d11d256))
* stop the update tree check refusing its own ps read ([#396](https://github.com/ANT1OFF/gram/issues/396)) ([26e8e0e](https://github.com/ANT1OFF/gram/commit/26e8e0e9575d147df96f5956c961da74cd88a8bc))

## [1.19.0](https://github.com/ANT1OFF/gram/compare/v1.18.0...v1.19.0) (2026-11-10)


### Features

* Codex workers run in Auto on Codex's auto-review where no outward gate holds ([#370](https://github.com/ANT1OFF/gram/issues/370)) ([5e689fc](https://github.com/ANT1OFF/gram/commit/5e689fc4227d38b8c73a1f42f24d7030b30a16fe))
* joined machines report their models ([#376](https://github.com/ANT1OFF/gram/issues/376)) ([09fcb66](https://github.com/ANT1OFF/gram/commit/09fcb666463371e18104493c4385661e2a2415d0))
* mark model slots as following or yours, with Follow recommended and the effort cap ([#380](https://github.com/ANT1OFF/gram/issues/380)) ([6640995](https://github.com/ANT1OFF/gram/commit/664099538dac87cb9c46ab2a68066cfdcf12f265))
* Recommended setup switch, its Details and the turn-on sheet ([#377](https://github.com/ANT1OFF/gram/issues/377)) ([6588d60](https://github.com/ANT1OFF/gram/commit/6588d609775e8459426a65065ab83c9aecb9f197))
* retry at higher effort, then the next tier, as a ledger hint ([#378](https://github.com/ANT1OFF/gram/issues/378)) ([f21cc11](https://github.com/ANT1OFF/gram/commit/f21cc11537a6d7a55a613a8919ffa8c4da0ab569))
* the orchestrator knows the tiers and the effort ladder ([#375](https://github.com/ANT1OFF/gram/issues/375)) ([a976f90](https://github.com/ANT1OFF/gram/commit/a976f90b94dc9185790c6f2dd3bd1a84fa02c8f2))


### Bug Fixes

* a Codex-only workspace starts on a Codex orchestrator ([#372](https://github.com/ANT1OFF/gram/issues/372)) ([3ed8e3a](https://github.com/ANT1OFF/gram/commit/3ed8e3a6b95ab7a119c7b98e6de428fdb0540617))
* helpers follow the cheap tier, title at medium and the rest at low ([#369](https://github.com/ANT1OFF/gram/issues/369)) ([bd3a655](https://github.com/ANT1OFF/gram/commit/bd3a6550453a458ed97667246b5e6620b29f5ff3))
* order moved-base fixture checks after reconciliation ([#379](https://github.com/ANT1OFF/gram/issues/379)) ([7e5e630](https://github.com/ANT1OFF/gram/commit/7e5e630aaac00acb090a8a1f9e8f0cc1107c873a))
* preserve event routine wake deadlines during recovery ([#368](https://github.com/ANT1OFF/gram/issues/368)) ([bf3451d](https://github.com/ANT1OFF/gram/commit/bf3451d4cdfc03f51b166dc3d035cc96e8a0b021))

## [1.18.0](https://github.com/ANT1OFF/gram/compare/v1.17.0...v1.18.0) (2026-11-10)


### Features

* a calmer Workers tab, Memory's title alone, and sidebar edges that fit ([#357](https://github.com/ANT1OFF/gram/issues/357)) ([d5cef76](https://github.com/ANT1OFF/gram/commit/d5cef762e61ad3dd900e642ae2510632ad60ce27))
* a feature with nothing to report is one line in the orchestrator's chat ([#358](https://github.com/ANT1OFF/gram/issues/358)) ([4a182a7](https://github.com/ANT1OFF/gram/commit/4a182a709376f41bb27137cc2a08c667c89417e3))
* a machine's row is its name and state, with its details and rare actions put away ([#361](https://github.com/ANT1OFF/gram/issues/361)) ([8e4df36](https://github.com/ANT1OFF/gram/commit/8e4df36bc00d6237e359d1e819d466285a520b63))
* a new thread's form is the prompt and where it runs, with the rest under More options ([#365](https://github.com/ANT1OFF/gram/issues/365)) ([27a0077](https://github.com/ANT1OFF/gram/commit/27a0077bcff503fe8d0be47d8e1471606b6ecf87))
* docs by the task that wrote them, one doc per subject, and excerpts that say what was found ([#362](https://github.com/ANT1OFF/gram/issues/362)) ([f0d9b3a](https://github.com/ANT1OFF/gram/commit/f0d9b3a4eee69c2dfe96a306fa69c8ea24380473))
* model slots can follow a tier ([#367](https://github.com/ANT1OFF/gram/issues/367)) ([89bf39d](https://github.com/ANT1OFF/gram/commit/89bf39db11e9e4115b9c7a87b6e1912341de3f18))
* one frame for a reply's code blocks and tables, their buttons at the corner on hover ([#355](https://github.com/ANT1OFF/gram/issues/355)) ([b9f7700](https://github.com/ANT1OFF/gram/commit/b9f77004a7952ff7fec69ed066493e1d748b4aec))
* open a running command's output in the right panel ([#340](https://github.com/ANT1OFF/gram/issues/340)) ([017cf3a](https://github.com/ANT1OFF/gram/commit/017cf3a016f8e4b76796b1d690093d4a0d23b891))
* start a one-off chat in any folder on a joined machine ([#348](https://github.com/ANT1OFF/gram/issues/348)) ([d919aba](https://github.com/ANT1OFF/gram/commit/d919abacacd747c4923f9cc7e47577cb5136bbd7))
* steer, queue or interrupt a message to a working thread from the composer ([#366](https://github.com/ANT1OFF/gram/issues/366)) ([b6a8f0e](https://github.com/ANT1OFF/gram/commit/b6a8f0e97f91228feda107c3f00ceb00b0e962cb))
* the recommended model table and resolver ([#360](https://github.com/ANT1OFF/gram/issues/360)) ([e8c9c7c](https://github.com/ANT1OFF/gram/commit/e8c9c7ccbf647f0a3037f373ce411e5da10e8f8b))


### Bug Fixes

* a phone says what runs and what waits, instead of Stopped and the state twice ([#356](https://github.com/ANT1OFF/gram/issues/356)) ([78958f9](https://github.com/ANT1OFF/gram/commit/78958f9800ab702a1588892f0f8a7a42f977bea3))
* a steer cancels nothing, Gram's notices queue, and only an explicit interrupt cuts off tool calls ([#363](https://github.com/ANT1OFF/gram/issues/363)) ([11f8cdd](https://github.com/ANT1OFF/gram/commit/11f8cdd7437cebf03d5af6f3c8f4bc6799f20c55))
* a whole amber outline on request cards, state dots on feature cards, and a proper empty orchestrator chat ([#352](https://github.com/ANT1OFF/gram/issues/352)) ([618ba18](https://github.com/ANT1OFF/gram/commit/618ba183afdd61d3f8022eff17700b2070cafe3a))
* buttons say their words once, an update names its version once, and folds take the app's chevron ([#354](https://github.com/ANT1OFF/gram/issues/354)) ([a872961](https://github.com/ANT1OFF/gram/commit/a872961bb82cccc26c1ae64a4a1e80c2a03fb1d7))
* document spawn_worker's reserved machine names and refuse a blank one ([#343](https://github.com/ANT1OFF/gram/issues/343)) ([bdfae13](https://github.com/ANT1OFF/gram/commit/bdfae1361cd560a49b50fa14043c7b015feef4ba))
* end a tool a host restart cut off as interrupted, and stop redialling after a leave ([#349](https://github.com/ANT1OFF/gram/issues/349)) ([2dd5061](https://github.com/ANT1OFF/gram/commit/2dd50611fd1d0d39fcbc37022d24bafb506ea949))
* even columns in History and the Board's Done, one-line file ages in Memory, and a quieter short Inbox ([#353](https://github.com/ANT1OFF/gram/issues/353)) ([4334662](https://github.com/ANT1OFF/gram/commit/4334662eadb647e1ee11b2794c0f48e8206694af))
* find a joined machine's just-opened PR without waiting for its host's git state ([#347](https://github.com/ANT1OFF/gram/issues/347)) ([96fb4d3](https://github.com/ANT1OFF/gram/commit/96fb4d37e1e5c2523cdbc68fc3942d805ef89793))
* guide Claude workers away from shell safety prompts ([#364](https://github.com/ANT1OFF/gram/issues/364)) ([860a5f7](https://github.com/ANT1OFF/gram/commit/860a5f7daa10b224ef5a5f37863ca9c2d6c635f0))
* keep a diff row's file name, drop its zero counts, and stop its actions ghosting over them ([#351](https://github.com/ANT1OFF/gram/issues/351)) ([9da8e34](https://github.com/ANT1OFF/gram/commit/9da8e3497e28ebcaf96bd839a6e0daf920d1ccdf))
* resume sessions after an orderly host restart, and redial a silent link ([#346](https://github.com/ANT1OFF/gram/issues/346)) ([e1a8be0](https://github.com/ANT1OFF/gram/commit/e1a8be0df4f19d7dce49c5fe7ea37340d99928ab))
* set Tailscale Serve up again by itself, and say when Tailscale is down here ([#344](https://github.com/ANT1OFF/gram/issues/344)) ([bf2b36c](https://github.com/ANT1OFF/gram/commit/bf2b36ca87d475ca907a09d659bfae632def277c))
* the PR panel counts what blocks a merge once, and a check's link says Inspect job ([#359](https://github.com/ANT1OFF/gram/issues/359)) ([d22a40f](https://github.com/ANT1OFF/gram/commit/d22a40fcf3713f28a40c45d70f0d94fea8ce1282))
* verify release checksums without a platform shasum ([#345](https://github.com/ANT1OFF/gram/issues/345)) ([169206f](https://github.com/ANT1OFF/gram/commit/169206f44d71fe55e6320017bd88a1641f60bb3e))


### Performance Improvements

* cut a release without rerunning CI's tests or waiting on a coupled Linux build ([#341](https://github.com/ANT1OFF/gram/issues/341)) ([bd21537](https://github.com/ANT1OFF/gram/commit/bd21537914c23bee99c94748ef2997e4abde5b0b))

## [1.17.0](https://github.com/ANT1OFF/gram/compare/v1.16.0...v1.17.0) (2026-11-09)


### Features

* keep every workspace in the sidebar, never in At rest ([#317](https://github.com/ANT1OFF/gram/issues/317)) ([3b1bfb8](https://github.com/ANT1OFF/gram/commit/3b1bfb8d0e5fe4193d46a7376e1240a237fed706))
* say why a joined machine is offline, and update one that needs it ([#322](https://github.com/ANT1OFF/gram/issues/322)) ([e412205](https://github.com/ANT1OFF/gram/commit/e412205f618b659738cd7dc0b54e7340293a7790))
* sign in a joined machine to Claude with a setup-token from this Mac, with consent per machine ([#314](https://github.com/ANT1OFF/gram/issues/314)) ([daa678b](https://github.com/ANT1OFF/gram/commit/daa678b664492f1c489f629f7ff6ac0085c2fe62))
* update joined machines over their own connection, with rollback and automatic updates ([#336](https://github.com/ANT1OFF/gram/issues/336)) ([4ab126c](https://github.com/ANT1OFF/gram/commit/4ab126cd4e130996aa6ac3019308cd4d20950ab4))


### Bug Fixes

* continue a joined machine's turns after its host restarts ([#326](https://github.com/ANT1OFF/gram/issues/326)) ([326206b](https://github.com/ANT1OFF/gram/commit/326206b442d4e0c0414cc50aa783a6544e999d23))
* count a joined machine's worktree as the worker's own for full-auto merges ([a4456e4](https://github.com/ANT1OFF/gram/commit/a4456e40b50efd5e4608c9678ae6255ff4c87039))
* identify a joined machine's checkout by its machine and path ([#330](https://github.com/ANT1OFF/gram/issues/330)) ([d1fe808](https://github.com/ANT1OFF/gram/commit/d1fe80898fce9c195bb3eddfa5190117db8bee61))
* keep a joined machine's terminals reachable after a reconnect, and forks on the conversation's machine ([#329](https://github.com/ANT1OFF/gram/issues/329)) ([a32e106](https://github.com/ANT1OFF/gram/commit/a32e106aae1e94306058f1d8d15a1f243477a60e))
* pin machine dials to their access, keep dial nonces across restarts, and only leave once the host stopped ([#324](https://github.com/ANT1OFF/gram/issues/324)) ([a566866](https://github.com/ANT1OFF/gram/commit/a566866de4c7e2a3a8972aa29026b03fd98e0a60))
* read a joined machine's files on that machine, and carry attachments there ([#328](https://github.com/ANT1OFF/gram/issues/328)) ([959fb68](https://github.com/ANT1OFF/gram/commit/959fb6851be99252e49b02e4afd1c506583ff7b3))
* read a joined machine's terminals and agent pids on that machine ([#323](https://github.com/ANT1OFF/gram/issues/323)) ([03acabf](https://github.com/ANT1OFF/gram/commit/03acabffbb89c98c9ea99c0cecec1d8474d35e52))
* run a joined machine's local check there, and gate its merge on it ([#333](https://github.com/ANT1OFF/gram/issues/333)) ([6f0965e](https://github.com/ANT1OFF/gram/commit/6f0965e23fb9714e7d172c457a1cf3cf117e272d))
* secure joined-machine installation and validate cached apps ([#320](https://github.com/ANT1OFF/gram/issues/320)) ([5bde789](https://github.com/ANT1OFF/gram/commit/5bde7892e71bb7b427b2b80be98202dfb2cbf6ea))
* validate joined-machine repositories and worker admission ([#325](https://github.com/ANT1OFF/gram/issues/325)) ([9bfbae5](https://github.com/ANT1OFF/gram/commit/9bfbae588d1e5ed765a692894814b3794082d32a))

## [1.16.0](https://github.com/ANT1OFF/gram/compare/v1.15.1...v1.16.0) (2026-11-09)


### Features

* fold memory changes into the tool run around them ([#311](https://github.com/ANT1OFF/gram/issues/311)) ([1650037](https://github.com/ANT1OFF/gram/commit/1650037a7f9f150c254edb211cb7e5505765d869))
* pick a machine where a thread starts, and show and fix its Claude sign-in ([#318](https://github.com/ANT1OFF/gram/issues/318)) ([e35ec15](https://github.com/ANT1OFF/gram/commit/e35ec15cbac243c6908bfbad6e51a48dfe4c421f))


### Bug Fixes

* keep a joined machine's message when its send or steer doesn't arrive ([#327](https://github.com/ANT1OFF/gram/issues/327)) ([18b89aa](https://github.com/ANT1OFF/gram/commit/18b89aaa4135787634bd930ecc23ef37252a6ea2))
* keep a joined machine's sessions running through a dropped connection ([81ed140](https://github.com/ANT1OFF/gram/commit/81ed140be95a531beb0ffa1c99c27f06a3d98d5d))
* stop asking this disk about a joined machine's folders, and key checkouts once per sweep ([b20f7f6](https://github.com/ANT1OFF/gram/commit/b20f7f6d97891d900655dac55508acc67d2021e7))

## [1.15.1](https://github.com/ANT1OFF/gram/compare/v1.15.0...v1.15.1) (2026-11-09)


### Bug Fixes

* never resolve a joined machine's paths on this one ([24517b4](https://github.com/ANT1OFF/gram/commit/24517b4f738a980b65d86393b70740b96e3d2cd6))

## [1.15.0](https://github.com/ANT1OFF/gram/compare/v1.14.0...v1.15.0) (2026-11-09)


### Features

* add a machine over SSH, confirmed by the fingerprint it prints ([#309](https://github.com/ANT1OFF/gram/issues/309)) ([1d8eb7c](https://github.com/ANT1OFF/gram/commit/1d8eb7c8709248696233fd83b066394171951561))
* join a machine with one command, served by the main Gram ([#307](https://github.com/ANT1OFF/gram/issues/307)) ([6929869](https://github.com/ANT1OFF/gram/commit/69298695e63c711d64e1641761fb908bac039950))
* phone Needs you cards with worded actions, wrapped code, a clean usage axis ([#304](https://github.com/ANT1OFF/gram/issues/304)) ([1a25635](https://github.com/ANT1OFF/gram/commit/1a25635003ffa78138fdea9546177702fdaf8403))
* pick a joined machine for a new thread or a spawned worker, and tag its workers ([#306](https://github.com/ANT1OFF/gram/issues/306)) ([1179ccc](https://github.com/ANT1OFF/gram/commit/1179ccca67ec360969b5aa31ac6f97559782d477))
* place a new worktree thread on a joined machine ([#303](https://github.com/ANT1OFF/gram/issues/303)) ([267301d](https://github.com/ANT1OFF/gram/commit/267301d37ec59839277d77c43ea8cdde2552de71))
* turn on access over Tailscale from Add a machine ([#308](https://github.com/ANT1OFF/gram/issues/308)) ([710c2bd](https://github.com/ANT1OFF/gram/commit/710c2bd54be56e81b11b13c8d74598d618981164))

## [1.14.0](https://github.com/ANT1OFF/gram/compare/v1.13.0...v1.14.0) (2026-11-09)


### Features

* a phone layout for phone access ([#298](https://github.com/ANT1OFF/gram/issues/298)) ([46a8b15](https://github.com/ANT1OFF/gram/commit/46a8b15af0b1f678a78f51e83f87099230acb363))
* a run timeline for each turn ([#295](https://github.com/ANT1OFF/gram/issues/295)) ([b9ad3c7](https://github.com/ANT1OFF/gram/commit/b9ad3c70c5d67e7d6dbe4602d5155c09acd261d1))
* answer an agent's question in your own words beside its choices ([#294](https://github.com/ANT1OFF/gram/issues/294)) ([b1f19c4](https://github.com/ANT1OFF/gram/commit/b1f19c401e7d90d5143cd9016d88e51b7f81a256))
* joined machines as worker hosts, with their own clones and worktrees ([#301](https://github.com/ANT1OFF/gram/issues/301)) ([fe625af](https://github.com/ANT1OFF/gram/commit/fe625af5afd0bd94db9c99e91ab823b76233913b))
* let another machine join and dial in as a worker host ([#299](https://github.com/ANT1OFF/gram/issues/299)) ([424e063](https://github.com/ANT1OFF/gram/commit/424e06363bd3916725f5cf5890d6a898bdeefcdc))
* list, add, confirm and remove other machines in Settings → Machines ([#300](https://github.com/ANT1OFF/gram/issues/300)) ([050fefb](https://github.com/ANT1OFF/gram/commit/050fefb1bd941dccc5f5b5170876c308bd51c1c0))
* make a thread's new and restored worktrees in the host process ([#288](https://github.com/ANT1OFF/gram/issues/288)) ([8c974a8](https://github.com/ANT1OFF/gram/commit/8c974a850a080b20013a24036e86ff807e3b11cb))
* open Claude sessions in the host process ([#292](https://github.com/ANT1OFF/gram/issues/292)) ([9fcbc18](https://github.com/ANT1OFF/gram/commit/9fcbc185b4760854805c00d37ffab2192111ccb9))
* open terminals in the host process ([#290](https://github.com/ANT1OFF/gram/issues/290)) ([8b2e983](https://github.com/ANT1OFF/gram/commit/8b2e9830344402887ca451dc94c2c4f576510ab1))
* routines that start on events ([#289](https://github.com/ANT1OFF/gram/issues/289)) ([42dfbe6](https://github.com/ANT1OFF/gram/commit/42dfbe6745ce700182db7f26779e9c76ed24eb41))
* run the server and web app in a Linux container ([#297](https://github.com/ANT1OFF/gram/issues/297)) ([df75e6e](https://github.com/ANT1OFF/gram/commit/df75e6e7bd361a00ef7dacb4be3c5e506c51f2ef))
* run this machine's worker host as its own process, over the host protocol ([#285](https://github.com/ANT1OFF/gram/issues/285)) ([b8fcc27](https://github.com/ANT1OFF/gram/commit/b8fcc27356fc26c7d02b9a646e4c2f7effe6d8ce))
* run worktrees and local git state through the host process ([#287](https://github.com/ANT1OFF/gram/issues/287)) ([bfa3922](https://github.com/ANT1OFF/gram/commit/bfa39222d4ddbb4362af7a7b3e0a45c59119eaa4))
* show the tokens each turn used on its reply ([#293](https://github.com/ANT1OFF/gram/issues/293)) ([5087dd4](https://github.com/ANT1OFF/gram/commit/5087dd408cd4fe5d06421718051df41b38d00053))
* tidy the phone layout: no key hints, 44 px buttons, two-line History ([#302](https://github.com/ANT1OFF/gram/issues/302)) ([57dfa37](https://github.com/ANT1OFF/gram/commit/57dfa37743f3bf3f060975a69ea17c86c9e54a12))


### Bug Fixes

* deterministic read-worker seal test ([#296](https://github.com/ANT1OFF/gram/issues/296)) ([8f952a3](https://github.com/ANT1OFF/gram/commit/8f952a3d085967b62315d8f6f3f83263d80bbac8))
* event routines keep their events and re-seed on a new repository ([#291](https://github.com/ANT1OFF/gram/issues/291)) ([9af04b9](https://github.com/ANT1OFF/gram/commit/9af04b9bddffc12e0bd30b8babf3de2b16c69e0a))

## [1.13.0](https://github.com/ANT1OFF/gram/compare/v1.12.0...v1.13.0) (2026-11-08)


### Features

* a machine id on checkouts and workers, and a hosts migration ([#267](https://github.com/ANT1OFF/gram/issues/267)) ([2f17442](https://github.com/ANT1OFF/gram/commit/2f17442fdc6c08c539414fdb4afa3c041841a27e))
* **composer:** icons with their words on hover; Stop as an icon in Send's place ([#280](https://github.com/ANT1OFF/gram/issues/280)) ([88103dd](https://github.com/ANT1OFF/gram/commit/88103dde0cab04dde00b50b43f9fe31f7ff2928f))
* number each session's agent events and confirm each one once handled ([#273](https://github.com/ANT1OFF/gram/issues/273)) ([bfbfca0](https://github.com/ANT1OFF/gram/commit/bfbfca065d05774921618076b11d9af9ff9668a0))
* **server:** phone access switched from settings, with paired-browser list and live revoke ([#276](https://github.com/ANT1OFF/gram/issues/276)) ([6112f08](https://github.com/ANT1OFF/gram/commit/6112f08504aea5a353c707d45d887430d19f307f))
* **web:** group the sidebar by state in three sections with one header style and one-line rows ([#281](https://github.com/ANT1OFF/gram/issues/281)) ([d64000a](https://github.com/ANT1OFF/gram/commit/d64000aee733eec467559533e67f042ffec8a1a7))
* **web:** say Focus and Memory updates where people read Quiet and Dreams ([#277](https://github.com/ANT1OFF/gram/issues/277)) ([5d34671](https://github.com/ANT1OFF/gram/commit/5d346714c8ab95dc6b47c7dace2e313e66dd09b1))
* **web:** Settings → Machines → Phones and browsers ([#278](https://github.com/ANT1OFF/gram/issues/278)) ([fcc65ab](https://github.com/ANT1OFF/gram/commit/fcc65abd88d91a233bc92310e2f768d436992ae2))


### Bug Fixes

* one quiet line for a run of orchestrator updates, flat merged features ([#284](https://github.com/ANT1OFF/gram/issues/284)) ([24b7a5b](https://github.com/ANT1OFF/gram/commit/24b7a5b64094c064b7543aac0fbcd9f182af3f77))
* treat a newer Codex prerelease as newer in the runtime verdict ([#275](https://github.com/ANT1OFF/gram/issues/275)) ([9854e55](https://github.com/ANT1OFF/gram/commit/9854e55f0c1f1594797e1d324bf2e6597679eb2e))
* **web:** one needs-you mark, fewer title-bar glyphs, Copy and … under messages ([#279](https://github.com/ANT1OFF/gram/issues/279)) ([c7c1a6c](https://github.com/ANT1OFF/gram/commit/c7c1a6ceb435079cf2293ba0d3040739639544dc))


### Performance Improvements

* **git:** back off macOS watcher reconcile reads on idle checkouts ([#269](https://github.com/ANT1OFF/gram/issues/269)) ([bfd8d2c](https://github.com/ANT1OFF/gram/commit/bfd8d2c5748cf2acc35281197726be7680b99fda))
* **server:** number checkout changes and stop polling watched panes ([#272](https://github.com/ANT1OFF/gram/issues/272)) ([66fbaef](https://github.com/ANT1OFF/gram/commit/66fbaef2d09a57bcc1f8f824dafc31a8288bb83f))
* **server:** run the server's SQLite connection on a writer thread ([#268](https://github.com/ANT1OFF/gram/issues/268)) ([3ba80cc](https://github.com/ANT1OFF/gram/commit/3ba80ccd58f58b97870d7538712fb3f0666636d2))

## [1.12.0](https://github.com/ANT1OFF/gram/compare/v1.11.1...v1.12.0) (2026-11-08)


### Features

* calm the sidebar: one-line titles, agent marks only when mixed, one way to History ([#257](https://github.com/ANT1OFF/gram/issues/257)) ([a7686ed](https://github.com/ANT1OFF/gram/commit/a7686ed33bf5aadc52e84860ba0ff9e8cef7ba17))
* one choices chip for the composer's model, effort, mode and speed ([#263](https://github.com/ANT1OFF/gram/issues/263)) ([528328c](https://github.com/ANT1OFF/gram/commit/528328c4416e600227ae6e4666dc85fb616a2efe))
* one worker list, the Workers tab, with status lines and ⌘J ([#252](https://github.com/ANT1OFF/gram/issues/252)) ([8724312](https://github.com/ANT1OFF/gram/commit/8724312372d83492cf58d0513b367ba580c4d47d))
* **sidebar:** monogram rail tiles, an Idle fold, a neutral needs-you pill and one-line working rows ([#259](https://github.com/ANT1OFF/gram/issues/259)) ([b85224e](https://github.com/ANT1OFF/gram/commit/b85224ef6974a8d74c6d1040318e4ba471c58eb7))


### Bug Fixes

* accept newer Codex CLI versions with a warning ([#271](https://github.com/ANT1OFF/gram/issues/271)) ([13eb314](https://github.com/ANT1OFF/gram/commit/13eb314a0061f22f1924468f1d194802c63a1f44))
* one amber, quiet bars and PR chips, and no glyph beside the word it repeats ([#256](https://github.com/ANT1OFF/gram/issues/256)) ([d00249b](https://github.com/ANT1OFF/gram/commit/d00249bf827ec1e88a011ad50a0be4e3d229c9bd))
* one quiet band above the orchestrator's chat and the worker's composer, a still pending ring ([#255](https://github.com/ANT1OFF/gram/issues/255)) ([738733f](https://github.com/ANT1OFF/gram/commit/738733f618e72d77814c38e41554492ff6548df9))
* quiet the orchestrator chat so its reply leads ([#261](https://github.com/ANT1OFF/gram/issues/261)) ([cc00253](https://github.com/ANT1OFF/gram/commit/cc0025359595a93420b36e049b06ba2d764ad8c3))
* read Codex output lines in one pass and keep split characters whole ([#248](https://github.com/ANT1OFF/gram/issues/248)) ([c5d200e](https://github.com/ANT1OFF/gram/commit/c5d200e40adfa12235fa1f1b837b0275d48ad14f))
* **web:** one button language, a View menu for the diff, a full-width Board and a shorter Dreams view ([#260](https://github.com/ANT1OFF/gram/issues/260)) ([4e80999](https://github.com/ANT1OFF/gram/commit/4e80999c074cea440cccdaaf6fa602a01c2c9273))


### Performance Improvements

* keep each checkout's HEAD for the PR lookup while its ref files are unchanged ([#258](https://github.com/ANT1OFF/gram/issues/258)) ([ad4377d](https://github.com/ANT1OFF/gram/commit/ad4377d4b8cd2bad2bc3ca1b701539ec6f673f75))
* keep origin tips and origin/HEAD while their ref files are unchanged ([#251](https://github.com/ANT1OFF/gram/issues/251)) ([64a3964](https://github.com/ANT1OFF/gram/commit/64a39640fcdaaa6a10dcf0f9bc61280807a1a831))
* read only a fork's last messages to resume it, and only prompts for list_checkpoints ([#265](https://github.com/ANT1OFF/gram/issues/265)) ([c2a5881](https://github.com/ANT1OFF/gram/commit/c2a588117f5d19e5de4d64880b37f0d30d7d784b))
* read only a thread's opening for its title, and once it is past its first turn not at all ([#264](https://github.com/ANT1OFF/gram/issues/264)) ([28d8dce](https://github.com/ANT1OFF/gram/commit/28d8dce7864d78d083d09d3287c62bda84ede7c4))
* read only the messages a check needs, not the whole thread ([#247](https://github.com/ANT1OFF/gram/issues/247)) ([17309c6](https://github.com/ANT1OFF/gram/commit/17309c6bd3d1c79983f228735f5b1a7931a644ff))
* remember ahead/behind counts and trial merges by commit ([#249](https://github.com/ANT1OFF/gram/issues/249)) ([a9ee109](https://github.com/ANT1OFF/gram/commit/a9ee1090457ccf62cc762ec2916dc687f3f1e908))
* run search and the usage overview on a read-only SQLite worker ([#250](https://github.com/ANT1OFF/gram/issues/250)) ([07294b1](https://github.com/ANT1OFF/gram/commit/07294b159d1341a2b33e2be7c3ec7ef1b9a7caee))
* **server:** index message part types so part reads skip the history scan ([#266](https://github.com/ANT1OFF/gram/issues/266)) ([6268775](https://github.com/ANT1OFF/gram/commit/6268775dc1f2eeddc20a4571e798633680483760))
* **web:** render only the rail marks whose current state changes on scroll ([#253](https://github.com/ANT1OFF/gram/issues/253)) ([ac2741b](https://github.com/ANT1OFF/gram/commit/ac2741ba2c2aaf435249e9b68feb045eda27631a))

## [1.11.1](https://github.com/ANT1OFF/gram/compare/v1.11.0...v1.11.1) (2026-11-07)


### Bug Fixes

* make the title bar's usage meter an icon-only button and put Memory beside the orchestrator's title ([#243](https://github.com/ANT1OFF/gram/issues/243)) ([1b25478](https://github.com/ANT1OFF/gram/commit/1b25478db40e2407f80b7aea19d07da8eb7c80a9))
* stop a worker's title bar folding and unfolding Take over every few frames ([#246](https://github.com/ANT1OFF/gram/issues/246)) ([94e3f9b](https://github.com/ANT1OFF/gram/commit/94e3f9b228ef9d27509e2a638e1325538a89dd9d))

## [1.11.0](https://github.com/ANT1OFF/gram/compare/v1.10.0...v1.11.0) (2026-11-07)


### Features

* one heavier icon line, glyphs that stand in for words, dots for Done rows and a one-page Docs reader ([#220](https://github.com/ANT1OFF/gram/issues/220)) ([e89366b](https://github.com/ANT1OFF/gram/commit/e89366bcd37f1f2b2b226ea84a85e0339bc9bced))
* palette rows with kind icons and status dots, find in thread across undrawn rows, a filterable shortcut sheet, next/previous thread and ⌘D for the diff ([#219](https://github.com/ANT1OFF/gram/issues/219)) ([9043b7a](https://github.com/ANT1OFF/gram/commit/9043b7abb22306accc50d81701380f7ca7925101))
* recurring routines in the workspace charter, run by a crash-safe engine, and workers that read workspace memory ([#198](https://github.com/ANT1OFF/gram/issues/198)) ([1094fce](https://github.com/ANT1OFF/gram/commit/1094fce6c2fd9dce97296f09c4ee505369974b28))
* Settings → Usage with limit pace, Codex credits and 7/30-day history ([#217](https://github.com/ANT1OFF/gram/issues/217)) ([099c11b](https://github.com/ANT1OFF/gram/commit/099c11b3c8d4983cf4ddacf33b73caf79445ac60))
* snooze a thread, and fold worker takeover help once seen ([#221](https://github.com/ANT1OFF/gram/issues/221)) ([6d0defd](https://github.com/ANT1OFF/gram/commit/6d0defd050c999d6f6f8b0d6bcdba15c1c697d9a))


### Bug Fixes

* keep find busy until the server has answered the typed query ([#226](https://github.com/ANT1OFF/gram/issues/226)) ([98b33f3](https://github.com/ANT1OFF/gram/commit/98b33f3c8483ceecd69da1bee9a14d79db51b886))
* keep the report-issue dialog inside short windows ([#232](https://github.com/ANT1OFF/gram/issues/232)) ([47729cf](https://github.com/ANT1OFF/gram/commit/47729cf7fe0ead18949ce9d3b77a0cd5a7987471))
* keep the right panel's tab names, and select Branch when nothing is uncommitted ([#223](https://github.com/ANT1OFF/gram/issues/223)) ([00201b8](https://github.com/ANT1OFF/gram/commit/00201b869ca69060d03f061e3e36ec9009f71a9a))
* one needs-you count on every surface, and a just-started worker reads Starting ([#229](https://github.com/ANT1OFF/gram/issues/229)) ([91cc573](https://github.com/ANT1OFF/gram/commit/91cc573548ef07e5790770d9b18320f7ac7b2ded))
* persist merge uncertainty fences across restarts ([#202](https://github.com/ANT1OFF/gram/issues/202)) ([fcd9eb1](https://github.com/ANT1OFF/gram/commit/fcd9eb11ec95c46eaf18f5b8b2480a769d424e6b))
* remove timing dependencies from watcher and ownership tests ([#231](https://github.com/ANT1OFF/gram/issues/231)) ([93b3be1](https://github.com/ANT1OFF/gram/commit/93b3be1ba61c28333806fbdfc4bc10a64004183a))
* signal Codex startup readiness over a fixture socket ([#214](https://github.com/ANT1OFF/gram/issues/214)) ([4c3ef4e](https://github.com/ANT1OFF/gram/commit/4c3ef4e15febed6b8d6abaa1603f8e12c7f7c129))
* start New task where you are, label it, and return from Settings to the same place ([#224](https://github.com/ANT1OFF/gram/issues/224)) ([c187f30](https://github.com/ANT1OFF/gram/commit/c187f30adebce2a43bb93dace3c0b72b86a37584))


### Performance Improvements

* a scale fixture for the renderer, and a thread switch that re-renders only the rows it changes ([#222](https://github.com/ANT1OFF/gram/issues/222)) ([454c557](https://github.com/ANT1OFF/gram/commit/454c557c867464219dd5c835019f8801399944ec))
* load what the first screen doesn't show after first paint, and the rest in one file ([#227](https://github.com/ANT1OFF/gram/issues/227)) ([94aac6e](https://github.com/ANT1OFF/gram/commit/94aac6e6ac0cfb65547abd691a6a7cb24bd170da))
* measure large SQLite workloads and rank server stalls ([#215](https://github.com/ANT1OFF/gram/issues/215)) ([3ff73a3](https://github.com/ANT1OFF/gram/commit/3ff73a3509bb9e397764ccc9769c6efacfa59e28))
* seek feed revisions and stream global search ranks ([#218](https://github.com/ANT1OFF/gram/issues/218)) ([da75e19](https://github.com/ANT1OFF/gram/commit/da75e190f12aa6995f7582c0242ccb713aa0d305))

## [1.10.0](https://github.com/ANT1OFF/gram/compare/v1.9.0...v1.10.0) (2026-11-07)


### Features

* a Workers panel tab that groups an orchestrator's workers by status, with search, a filter and a slot for Docs ([#194](https://github.com/ANT1OFF/gram/issues/194)) ([b96799a](https://github.com/ANT1OFF/gram/commit/b96799a2b4f3be6b87e6c4afcf26a1b7d6d65ef6))
* composer pickers say their value, check it and confirm a pick; a clearer Stop ([#171](https://github.com/ANT1OFF/gram/issues/171)) ([721e97b](https://github.com/ANT1OFF/gram/commit/721e97b6a326e03e53815c97d9d7e922052712b9))
* Discover workspace, a survey a new workspace starts with and the user can run again ([#195](https://github.com/ANT1OFF/gram/issues/195)) ([455a2c5](https://github.com/ANT1OFF/gram/commit/455a2c5fb42f9e3a82c2db3f238e66c1420ca344))
* dock the Inbox beside the work, with short list rows ([#179](https://github.com/ANT1OFF/gram/issues/179)) ([084c9cd](https://github.com/ANT1OFF/gram/commit/084c9cd0c442fcc954480de7b1621d7896cde7dd))
* fewer status states without a legend, one alarm per failure, status words before PR chips, short words in the status strip, firmer light selection ([#185](https://github.com/ANT1OFF/gram/issues/185)) ([23858c4](https://github.com/ANT1OFF/gram/commit/23858c480d61d44b934fc6d49c0dcf4317f6f489))
* larger, firmer secondary text, a type scale with distinct steps, icon sizes per context, middle-cut sidebar titles, said defaults, an equal merge summary, weighted settings rows, History status apart from its action, and a centred memory review ([#188](https://github.com/ANT1OFF/gram/issues/188)) ([b9aa18c](https://github.com/ANT1OFF/gram/commit/b9aa18c61f74cf3cf709584d9a417158863f4ffd))
* legible secondary text, firmer light edges and clearer status marks ([#205](https://github.com/ANT1OFF/gram/issues/205)) ([7a2e149](https://github.com/ANT1OFF/gram/commit/7a2e14925a62d08edd88118eb7dc583e3ea3fa50))
* one approval verb set with a scoped receipt, anchored General settings, a View menu on the review bar, speed in words, a compact Dreams page and a wording sweep ([#182](https://github.com/ANT1OFF/gram/issues/182)) ([5f5352f](https://github.com/ANT1OFF/gram/commit/5f5352fb77f464661e41544c0bebfe57bbbf30e2))
* one count for what needs you, one answer receipt, a neutral usage meter, thread context in the Inbox ([#172](https://github.com/ANT1OFF/gram/issues/172)) ([d59d997](https://github.com/ANT1OFF/gram/commit/d59d997dd14896ea951befa0f715506958597150))
* one spacing rhythm and quieter, single-weight icons ([#196](https://github.com/ANT1OFF/gram/issues/196)) ([34cf6f4](https://github.com/ANT1OFF/gram/commit/34cf6f42c0219757aab5e3c88086d9021c503a75))
* one two-line sidebar row, one dot per state with a legend, a folded setup chip, a turn-aware plan strip, light digests and a content-width Board ([#180](https://github.com/ANT1OFF/gram/issues/180)) ([e26c7dd](https://github.com/ANT1OFF/gram/commit/e26c7dd3ee8b1ffb1d2dd953b4a36398e28aaaa5))
* one way into the Inbox and usage, a folding setup banner, destinations first in a shorter palette, and a narrower usage popover ([#184](https://github.com/ANT1OFF/gram/issues/184)) ([96dc9c9](https://github.com/ANT1OFF/gram/commit/96dc9c9194445148ec6aef6b3811a59704b37d87))
* open a worker beside its orchestrator's chat in the right panel's Thread tab to read and steer it, the orchestrator's messages folded to one line, and New where you last looked ([#200](https://github.com/ANT1OFF/gram/issues/200)) ([727e154](https://github.com/ANT1OFF/gram/commit/727e154146a13464ebc124fd87d8a2e1269072a4))
* plain New form with one authority line, one card per retried turn, one PR blocker summary, review keeps the chat's room, old-thread actions, inline first-run steps ([#178](https://github.com/ANT1OFF/gram/issues/178)) ([035cf99](https://github.com/ANT1OFF/gram/commit/035cf99f96dfb4ab04f7fb0a3f6f0ed745c77b55))
* readable settings, Save/Cancel and Undo on typed fields, labelled usage, Dreams run cards, theme previews, a stronger light scrim and one approval verb ([#177](https://github.com/ANT1OFF/gram/issues/177)) ([f7bcdc3](https://github.com/ANT1OFF/gram/commit/f7bcdc3836024bdb13a0da667f7c96dcf40f86a9))
* repeat starts fold to the brief, starting progress, PR blocker first, shortcut search, save hint, first-run search ([#174](https://github.com/ANT1OFF/gram/issues/174)) ([941192b](https://github.com/ANT1OFF/gram/commit/941192b38e9161b797ab9fff89e963ced5ebb5e0))
* review an oversized diff here, a chunk of hunks at a time, or as a summary ([#170](https://github.com/ANT1OFF/gram/issues/170)) ([de202ce](https://github.com/ANT1OFF/gram/commit/de202ceb244a816e52b3e9121722ee59e262f261))
* separate dark surfaces, one amber, tighter headings and a clearer secondary step, two-line sidebar titles, one icon stroke, a named sound preview and dot meanings on hover ([#190](https://github.com/ANT1OFF/gram/issues/190)) ([2e7d758](https://github.com/ANT1OFF/gram/commit/2e7d758593f5710b484b5e0d401a54437a144556))
* Start says what it checks, one where/who/merge summary, a compact Inbox list with a divider, a one-line first run, the old thread's saved outcome and a Board Done band ([#183](https://github.com/ANT1OFF/gram/issues/183)) ([482b697](https://github.com/ANT1OFF/gram/commit/482b6978949e83f10ed1a148731e86111538f68c))
* stronger current row, one elevation step, a readable Board stage bar and one date format ([#175](https://github.com/ANT1OFF/gram/issues/175)) ([3081f44](https://github.com/ANT1OFF/gram/commit/3081f449a2c6efc1bfc068a9a4e2b53a1e677973))
* the approval card under the tool row it decides, Stop steps back while a turn waits on you, a named usage limit with a full Retry, what Take over changes, and a Merge button that says it is blocked ([#191](https://github.com/ANT1OFF/gram/issues/191)) ([51f4b81](https://github.com/ANT1OFF/gram/commit/51f4b81526fb981a93574bc589e150e7badd9b10))
* the narrow composer keeps short values, one toolbar order, Stop in words, title-bar hover labels ([#181](https://github.com/ANT1OFF/gram/issues/181)) ([d309540](https://github.com/ANT1OFF/gram/commit/d3095406ae31d7dd45d07475384a282dab709acd))
* the setup notice once as an icon, whole words in the status strip, the title before secondary header items, Settings as its own place, hints only when pointed at, and composed first-run, outcome, Board and History ([#192](https://github.com/ANT1OFF/gram/issues/192)) ([3ca99e6](https://github.com/ANT1OFF/gram/commit/3ca99e687a89048605849601a7c51dea1434bac0))
* the waiting row links to its approval, one neutral disabled style, an inline Board Done, sentence-case headings, a firmer dark scrim, auto Focus review when cramped, and room for code, the Inbox and Quiet's context ([#186](https://github.com/ANT1OFF/gram/issues/186)) ([d7262fa](https://github.com/ANT1OFF/gram/commit/d7262faae1581467c4beb354e15db329c4477e8c))
* workspace docs: publish_doc, doc cards, a pinned chip and an editable Docs tab ([#197](https://github.com/ANT1OFF/gram/issues/197)) ([277fbb4](https://github.com/ANT1OFF/gram/commit/277fbb4399d6a8b6080f6f1cc185b24b3143d5e9))


### Bug Fixes

* a stopped Watch PR isn't a failing PR, the merge wait doesn't go stale, and the refusal is clear ([#176](https://github.com/ANT1OFF/gram/issues/176)) ([372b17a](https://github.com/ANT1OFF/gram/commit/372b17a8b057163d45d5ec0f4c7da932b9ea2de5))
* effort keeps a short word in a narrow composer beside a review ([#189](https://github.com/ANT1OFF/gram/issues/189)) ([140157c](https://github.com/ANT1OFF/gram/commit/140157c2873b28614560b591ba633d936ce37464))
* one status vocabulary, scoped blocker counts, one attention entry, honest tab, gauge and error states, a catch-up that never repeats ([#187](https://github.com/ANT1OFF/gram/issues/187)) ([8eb8a4a](https://github.com/ANT1OFF/gram/commit/8eb8a4a9561ca6db6855f20551469e87d1c45da4))
* pin usage-limit test clocks across midnight ([#201](https://github.com/ANT1OFF/gram/issues/201)) ([26da3d6](https://github.com/ANT1OFF/gram/commit/26da3d6fa22cbbcc3dc0fe531761211b7a5a6103))
* stabilize Board measurements and sidebar interactions ([#193](https://github.com/ANT1OFF/gram/issues/193)) ([e600d01](https://github.com/ANT1OFF/gram/commit/e600d01449db46fbd902a14870c7feb27c3dc7bb))

## [1.9.0](https://github.com/ANT1OFF/gram/compare/v1.8.0...v1.9.0) (2026-11-05)


### Features

* a visible Focus review action and named review tabs ([#149](https://github.com/ANT1OFF/gram/issues/149)) ([b2b4e0b](https://github.com/ANT1OFF/gram/commit/b2b4e0b5ce2b9af5fdb6ff81e780b6c3610fa9bb))
* Board defaults to a compact task grid ([#151](https://github.com/ANT1OFF/gram/issues/151)) ([0a590d2](https://github.com/ANT1OFF/gram/commit/0a590d27314206ae3de267ba9cc182076e57f374))
* clearer secondary text, less repeated metadata, a balanced reading column ([#169](https://github.com/ANT1OFF/gram/issues/169)) ([e81c8b4](https://github.com/ANT1OFF/gram/commit/e81c8b4256a19f5a092c460334bf779cb108bead))
* design tokens for type, spacing and radius, with a drift lint ([#158](https://github.com/ANT1OFF/gram/issues/158)) ([b297434](https://github.com/ANT1OFF/gram/commit/b297434f8ef0fc30a252a6c9659e4db6b9e129e8))
* feedback during and after actions ([#168](https://github.com/ANT1OFF/gram/issues/168)) ([1b03f1d](https://github.com/ANT1OFF/gram/commit/1b03f1dc2dabea1384b70eaffa4181beea222700))
* grouped transcript updates, honest approval states and scopes ([#152](https://github.com/ANT1OFF/gram/issues/152)) ([a9453e7](https://github.com/ANT1OFF/gram/commit/a9453e711963d991cdccc74463c8f623362612b6))
* leaner title bar, one selection style, first-run primary action ([#161](https://github.com/ANT1OFF/gram/issues/161)) ([ce412fd](https://github.com/ANT1OFF/gram/commit/ce412fd7ed83117ef88d8493c587d81067709dde))
* new workers start as Starting… with a short title; New names where it runs; first run leads with the repository ([#167](https://github.com/ANT1OFF/gram/issues/167)) ([28c40c2](https://github.com/ANT1OFF/gram/commit/28c40c2e19d5613729c284791f07573e597db90e))
* one header row over the orchestrator chat, scoped attention counts, Inbox opens on the newest ask ([#166](https://github.com/ANT1OFF/gram/issues/166)) ([0a6bbe7](https://github.com/ANT1OFF/gram/commit/0a6bbe78adaba5071e90b3bbd82977aba202389e))
* one Inbox for everything that needs you ([#156](https://github.com/ANT1OFF/gram/issues/156)) ([8f23d5e](https://github.com/ANT1OFF/gram/commit/8f23d5ef1cb9d8826af0c4f5ffcdc57cdef08479))
* orchestrator status header and a quieter chat ([#154](https://github.com/ANT1OFF/gram/issues/154)) ([7c9a8e5](https://github.com/ANT1OFF/gram/commit/7c9a8e5f23b67831d053f93d1aefcd90270b8653))
* settings without an Advanced page, regrouped and polished ([#155](https://github.com/ANT1OFF/gram/issues/155)) ([7fe025f](https://github.com/ANT1OFF/gram/commit/7fe025f1914335f31d98c5411395f0a163a8de61))
* sidebar search row, active-first rows, bounded Done ([#148](https://github.com/ANT1OFF/gram/issues/148)) ([9f1ab5a](https://github.com/ANT1OFF/gram/commit/9f1ab5a11dec52068d8c7118a2964a8f96c32192))
* text labels on right-panel tabs ([#143](https://github.com/ANT1OFF/gram/issues/143)) ([7380c69](https://github.com/ANT1OFF/gram/commit/7380c692ec1a535beabe872dcc3afc33d082aaf6))
* tighter settings, a readable Memory overview and labelled usage ([#153](https://github.com/ANT1OFF/gram/issues/153)) ([be8e6b2](https://github.com/ANT1OFF/gram/commit/be8e6b29e855645bf20ef428d4a8779f3480cd5e))


### Bug Fixes

* a worker started from New starts running, with clearer New choices ([#147](https://github.com/ANT1OFF/gram/issues/147)) ([cf3fc7e](https://github.com/ANT1OFF/gram/commit/cf3fc7e42f9f99d0cefa078bc8384708443ec328))
* ask state, quick answers and jump context stay in sync ([#150](https://github.com/ANT1OFF/gram/issues/150)) ([3356f79](https://github.com/ANT1OFF/gram/commit/3356f79080bcd3b0fe3ab844ea83643bc34326c4))
* explain why a full-auto merge still needs approval ([#164](https://github.com/ANT1OFF/gram/issues/164)) ([e57a045](https://github.com/ANT1OFF/gram/commit/e57a045b051573ad759e3b52a24f3c29e0df9a50))
* make unsettled jump wheel coverage deterministic ([#165](https://github.com/ANT1OFF/gram/issues/165)) ([1f06441](https://github.com/ANT1OFF/gram/commit/1f064417cee6b27db7d13673d6f25be45ca64039))
* **test:** deterministic local-check timeout, profiler and dreams tests ([#163](https://github.com/ANT1OFF/gram/issues/163)) ([c2df38d](https://github.com/ANT1OFF/gram/commit/c2df38df1b7c05c3d9ca1b7fc8701f317d874dc7))
* the line above the composer is the Undo alone; one count per view ([#162](https://github.com/ANT1OFF/gram/issues/162)) ([2f965bf](https://github.com/ANT1OFF/gram/commit/2f965bfd2da20a198407cce2e3a374ebf4ea6f75))

## [1.8.0](https://github.com/ANT1OFF/gram/compare/v1.7.0...v1.8.0) (2026-11-04)


### Features

* answer every ask from the Asks dock ([#125](https://github.com/ANT1OFF/gram/issues/125)) ([51e1b6c](https://github.com/ANT1OFF/gram/commit/51e1b6cac6b7fd80d802517c60bfa1b78379da75))
* calmer title bar with grouped controls and an overflow menu ([#123](https://github.com/ANT1OFF/gram/issues/123)) ([ceb74c0](https://github.com/ANT1OFF/gram/commit/ceb74c03969de0df3fb354c792f2dd161105e9f1))
* compact Board lanes and a grouped Needs-you list ([#133](https://github.com/ANT1OFF/gram/issues/133)) ([f401f75](https://github.com/ANT1OFF/gram/commit/f401f751677a603494e99cc4a46bcad841ae19ec))
* consistent icon set, hit areas and tooltips ([#140](https://github.com/ANT1OFF/gram/issues/140)) ([6013dd3](https://github.com/ANT1OFF/gram/commit/6013dd3e66324933c2f1caf46c4c382505e4225a))
* failures first, with stop and retry receipts ([#135](https://github.com/ANT1OFF/gram/issues/135)) ([08804ca](https://github.com/ANT1OFF/gram/commit/08804ca7dfc95a6bb67315f6b25883bfaf1f1e44))
* focused settings layout and an outcome-first Memory page ([#142](https://github.com/ANT1OFF/gram/issues/142)) ([582b269](https://github.com/ANT1OFF/gram/commit/582b2695fba726a758108b9aae2ce953e85e80d8))
* keep the computer awake while agents run ([#124](https://github.com/ANT1OFF/gram/issues/124)) ([8d787f9](https://github.com/ANT1OFF/gram/commit/8d787f93142bf2b8dc4a9a8f600e1d81ae327650))
* model picker search and favourites ([#129](https://github.com/ANT1OFF/gram/issues/129)) ([1507fd6](https://github.com/ANT1OFF/gram/commit/1507fd645135e44f1ced6b4d9270e7d2fce03480))
* one answer surface and one answer rule for every ask ([#134](https://github.com/ANT1OFF/gram/issues/134)) ([f3d56e8](https://github.com/ANT1OFF/gram/commit/f3d56e8baef5b94f69f8c30ebc78521fa05dbd1f))
* one History view with search and filters ([#132](https://github.com/ANT1OFF/gram/issues/132)) ([3f03994](https://github.com/ANT1OFF/gram/commit/3f03994a0c57040a6a321d14f678d3b80f613c36))
* one meaning per status colour; amber for needs-you only ([#121](https://github.com/ANT1OFF/gram/issues/121)) ([7d325a2](https://github.com/ANT1OFF/gram/commit/7d325a2b3ffe89b17d809370ed56d9404f48d20c))
* one New form and a first run that explains Gram ([#127](https://github.com/ANT1OFF/gram/issues/127)) ([f975903](https://github.com/ANT1OFF/gram/commit/f975903d433f2b56b8922436168aab45d17eef65))
* plain role, mode and autonomy explanations; first-run setup actions ([#131](https://github.com/ANT1OFF/gram/issues/131)) ([60add02](https://github.com/ANT1OFF/gram/commit/60add020185201c352ec9fcf08555fe8df885312))
* project scripts as one-click actions ([#139](https://github.com/ANT1OFF/gram/issues/139)) ([2c5ed2a](https://github.com/ANT1OFF/gram/commit/2c5ed2a2ec4685f13491100c612f57f7d7fc834c))
* roomier review panel with focus mode, wrap and ignore-whitespace ([#138](https://github.com/ANT1OFF/gram/issues/138)) ([4eff08a](https://github.com/ANT1OFF/gram/commit/4eff08ac06be8b7b882615b01095168251f8bb91))
* settings rows with descriptions and plain-language labels ([#126](https://github.com/ANT1OFF/gram/issues/126)) ([8924852](https://github.com/ANT1OFF/gram/commit/8924852072baa3a09934d9995712e70f1d641e37))
* show Codex credits to the orchestrator ([#118](https://github.com/ANT1OFF/gram/issues/118)) ([edbcd7f](https://github.com/ANT1OFF/gram/commit/edbcd7ff0d6757c5d7fad7d66e977240023a320f))
* transcript text size and width settings ([#136](https://github.com/ANT1OFF/gram/issues/136)) ([579dff0](https://github.com/ANT1OFF/gram/commit/579dff02864972cf50c7eb8cd5b858164bdc9dd5))
* undo a turn's file edits from the turn footer ([#128](https://github.com/ANT1OFF/gram/issues/128)) ([987e1d2](https://github.com/ANT1OFF/gram/commit/987e1d25656f3fcee19696924c6e8cd005aa9137))


### Bug Fixes

* header Run script leaves every chip room at 1440 px ([#141](https://github.com/ANT1OFF/gram/issues/141)) ([b0eefe5](https://github.com/ANT1OFF/gram/commit/b0eefe5593fc0c0646a071dcdbe6ebfe36afc172))
* transcript timers, stray gutter glyph and composer feedback ([#122](https://github.com/ANT1OFF/gram/issues/122)) ([549e46b](https://github.com/ANT1OFF/gram/commit/549e46bd1f7a8aeca6df2890b7b2d617dd48ecc9))

## [1.7.0](https://github.com/ANT1OFF/gram/compare/v1.6.0...v1.7.0) (2026-11-03)


### Features

* icon-only speed and mode pickers in the composer ([#115](https://github.com/ANT1OFF/gram/issues/115)) ([6392f07](https://github.com/ANT1OFF/gram/commit/6392f07a8cf3042ff5da268b56dda0bff606861f))
* icon-only speed and mode pickers in the new-thread form ([#117](https://github.com/ANT1OFF/gram/issues/117)) ([c70d37b](https://github.com/ANT1OFF/gram/commit/c70d37b397d47d2f6dcc494570b2e4f94b98e7e0))

## [1.6.0](https://github.com/ANT1OFF/gram/compare/v1.5.0...v1.6.0) (2026-11-03)


### Features

* condition wakes for schedule_wake (branch moved, thread finished) ([#108](https://github.com/ANT1OFF/gram/issues/108)) ([550545a](https://github.com/ANT1OFF/gram/commit/550545a75132094c2727114e618a8418f6710fa9))
* merge freeze that holds Gram's own merges, and a freezeLifted wake ([#110](https://github.com/ANT1OFF/gram/issues/110)) ([5096a48](https://github.com/ANT1OFF/gram/commit/5096a480cd51242e999c8b6cac680bd3bd1320fa))
* **orchestration:** wake on an upstream release or an installed version change ([#112](https://github.com/ANT1OFF/gram/issues/112)) ([efdd8fa](https://github.com/ANT1OFF/gram/commit/efdd8fa1155d20010ea2aaef88f2548598d94cd8))
* **orchestration:** wake on stuck CI and on machine load or low disk ([#111](https://github.com/ANT1OFF/gram/issues/111)) ([be9f98f](https://github.com/ANT1OFF/gram/commit/be9f98fc2802ac63f0aae063ef2034be51ada492))
* **web:** show what a worker or orchestrator is waiting on ([#113](https://github.com/ANT1OFF/gram/issues/113)) ([4a2ae69](https://github.com/ANT1OFF/gram/commit/4a2ae696f88570e7653374fdad5949cc0bb2bf01))

## [1.5.0](https://github.com/ANT1OFF/gram/compare/v1.4.0...v1.5.0) (2026-11-03)


### Features

* **voice:** a normal Voice setting with a push-to-talk key picker ([#98](https://github.com/ANT1OFF/gram/issues/98)) ([a49acdf](https://github.com/ANT1OFF/gram/commit/a49acdf8d061dcdafd0853c72e7f459ab7174e81))
* **voice:** recognise this project's names ([#102](https://github.com/ANT1OFF/gram/issues/102)) ([d306e35](https://github.com/ANT1OFF/gram/commit/d306e3518eb4e51476636a438ea56e4ec00f1be4))
* **voice:** spoken symbols, formatting and filler clean-up ([#99](https://github.com/ANT1OFF/gram/issues/99)) ([912b5e5](https://github.com/ANT1OFF/gram/commit/912b5e5732958a5441eb701b307dabf98c3db10d))
* **voice:** voice input on Linux with a TTS-free sherpa-onnx build ([#100](https://github.com/ANT1OFF/gram/issues/100)) ([4606b96](https://github.com/ANT1OFF/gram/commit/4606b96b2b01b5232c51fe068be33c5362f52433))


### Bug Fixes

* **release:** stop the release notes saying voice is missing on Linux ([#107](https://github.com/ANT1OFF/gram/issues/107)) ([fbde4f2](https://github.com/ANT1OFF/gram/commit/fbde4f27906424ff7002d1286fc859418df1e2c5))
* **worktrees:** sweep archived merged and no-PR worker worktrees ([#103](https://github.com/ANT1OFF/gram/issues/103)) ([b9ed8d4](https://github.com/ANT1OFF/gram/commit/b9ed8d4460c1ed50b8ceeb1da5da98da218ec0b0))

## [1.4.0](https://github.com/ANT1OFF/gram/compare/v1.3.1...v1.4.0) (2026-11-02)


### Features

* **agents:** identify Gram's Claude processes as the gram entrypoint ([#91](https://github.com/ANT1OFF/gram/issues/91)) ([f7dd703](https://github.com/ANT1OFF/gram/commit/f7dd703eee5da11dea17ecdf07617ddb4ebbe12f))
* **desktop:** run on Linux ([#82](https://github.com/ANT1OFF/gram/issues/82)) ([1d37deb](https://github.com/ANT1OFF/gram/commit/1d37debd4ba6dbcd61f9f2ba9e573a891ed877ac))
* **desktop:** turn voice input off on Linux with one check ([#79](https://github.com/ANT1OFF/gram/issues/79)) ([470ff8b](https://github.com/ANT1OFF/gram/commit/470ff8b2a0cfe1b5084d0abae659c42794701bc2))
* **orchestration:** a person's PR comment wakes the worker that owns it ([#86](https://github.com/ANT1OFF/gram/issues/86)) ([19bdc1c](https://github.com/ANT1OFF/gram/commit/19bdc1c0dd3366885d2c6f81b33d5b7f5601467c))
* **orchestration:** a wrap-up turn when a worker stops without reporting ([#88](https://github.com/ANT1OFF/gram/issues/88)) ([36a07fb](https://github.com/ANT1OFF/gram/commit/36a07fbb6e69dfc1f3dcaa8da4eefb947a4f75e9))
* **orchestration:** workers say what they ruled out and check before repeating ([#90](https://github.com/ANT1OFF/gram/issues/90)) ([8bdce01](https://github.com/ANT1OFF/gram/commit/8bdce0156500e5cf1080cf4b2e05d11a7db70654))
* **release:** publish and update Linux AppImage and .deb ([#95](https://github.com/ANT1OFF/gram/issues/95)) ([c33c464](https://github.com/ANT1OFF/gram/commit/c33c46458905e469ccbf64a704a90b4c3a4b3fc3))
* **voice:** an accurate mode with a Parakeet pass on each pause ([#83](https://github.com/ANT1OFF/gram/issues/83)) ([2b04a52](https://github.com/ANT1OFF/gram/commit/2b04a529333a039ffb8f3ce9fb2f71bc5d3271cb))
* **voice:** hold one key to talk, with a tone at each end ([#87](https://github.com/ANT1OFF/gram/issues/87)) ([1a9b3ef](https://github.com/ANT1OFF/gram/commit/1a9b3ef168f232e5aea2293de5302a6463d5554e))
* **voice:** start capture at the press, and an opt-in ready microphone ([#81](https://github.com/ANT1OFF/gram/issues/81)) ([505d240](https://github.com/ANT1OFF/gram/commit/505d240a6c6e4d7d79520248b0818acd9264d342))
* **web:** a Done section that keeps the last 7 days ([#65](https://github.com/ANT1OFF/gram/issues/65)) ([8c7bd49](https://github.com/ANT1OFF/gram/commit/8c7bd491870f93ae961fd7d3cc6e1412940ca351))
* **web:** Done lists every finished chat ([#67](https://github.com/ANT1OFF/gram/issues/67)) ([c91d9ac](https://github.com/ANT1OFF/gram/commit/c91d9ac51a3f7bfafba756faa2fa40059e1cab03))
* **web:** one attention count, quieter rows, a sidebar and board that agree ([#92](https://github.com/ANT1OFF/gram/issues/92)) ([f193da4](https://github.com/ANT1OFF/gram/commit/f193da4a57fcbd01accbd76fd695da3bb7dbb5f3))
* **web:** orchestrator → workers in the sidebar, a board that matches ([#80](https://github.com/ANT1OFF/gram/issues/80)) ([686e737](https://github.com/ANT1OFF/gram/commit/686e7372d43ae639fa066c7be2afa16ccca28713))


### Bug Fixes

* **desktop:** harden the Linux key vault and autostart entry ([#85](https://github.com/ANT1OFF/gram/issues/85)) ([4b35eac](https://github.com/ANT1OFF/gram/commit/4b35eac88ff85820c535415031668488e9f533c6))
* **e2e:** hold the t-flaky turn while the smoke test reads its opening line ([#93](https://github.com/ANT1OFF/gram/issues/93)) ([2edc4ac](https://github.com/ANT1OFF/gram/commit/2edc4ac289ef17b396f68ef25d44751d21affc1a))
* **e2e:** release the dictation tap as soon as a word is heard ([#94](https://github.com/ANT1OFF/gram/issues/94)) ([7781194](https://github.com/ANT1OFF/gram/commit/778119452d8e8a39c73e5a1c82c8c865d0bdaf6b))
* prepare only approved local-check sources ([#32](https://github.com/ANT1OFF/gram/issues/32)) ([af3fab7](https://github.com/ANT1OFF/gram/commit/af3fab78c17a9d7a42feb6b4fd733d7645f95fc2))
* repair main after [#32](https://github.com/ANT1OFF/gram/issues/32) ([#68](https://github.com/ANT1OFF/gram/issues/68)) ([ce352e6](https://github.com/ANT1OFF/gram/commit/ce352e608d7949828db4af6a4b3d125fd35d4cb2))
* **voice:** keep the last word after release ([#78](https://github.com/ANT1OFF/gram/issues/78)) ([cc40a47](https://github.com/ANT1OFF/gram/commit/cc40a471c32e814e4ef92caa23d37cb8c667140f))

## [1.3.1](https://github.com/ANT1OFF/gram/compare/v1.3.0...v1.3.1) (2026-11-01)


### Bug Fixes

* **codex:** move to 0.166.0 and omit unset reasoning effort ([#64](https://github.com/ANT1OFF/gram/issues/64)) ([2d805fe](https://github.com/ANT1OFF/gram/commit/2d805fecd77360a0ea46e145f1a6b0f477b77b97))
* **deps:** write minimumReleaseAge as seconds for Dependabot's Bun ([#62](https://github.com/ANT1OFF/gram/issues/62)) ([3f2d2ea](https://github.com/ANT1OFF/gram/commit/3f2d2ea1d9d7016e83ac4a3494e5c890abdfd02b))

## [1.3.0](https://github.com/ANT1OFF/gram/compare/v1.2.2...v1.3.0) (2026-10-31)


### Features

* **web:** a Done line for finished threads and a right-click menu on workspaces ([#37](https://github.com/ANT1OFF/gram/issues/37)) ([0469daf](https://github.com/ANT1OFF/gram/commit/0469daf85e0fcc8d4a34dde333e8f7396230eb48))
* **web:** a narrower, calmer sidebar ([#49](https://github.com/ANT1OFF/gram/issues/49)) ([364e084](https://github.com/ANT1OFF/gram/commit/364e084509410ef048bf17b191dc65d2f9d30b0e))
* **web:** fold finished turns to one row ([#52](https://github.com/ANT1OFF/gram/issues/52)) ([30e2e36](https://github.com/ANT1OFF/gram/commit/30e2e365e1305be8d85895b37094ff9849de4882))
* **web:** one owner per status in the thread pane ([#46](https://github.com/ANT1OFF/gram/issues/46)) ([18edeb0](https://github.com/ANT1OFF/gram/commit/18edeb0efc0ea35549bcaccf6d2866669c7b470a))
* **web:** one send button that takes what the composer can do ([#54](https://github.com/ANT1OFF/gram/issues/54)) ([800bfa4](https://github.com/ANT1OFF/gram/commit/800bfa4adfe4c051ae98b6c50d9932498683391e))
* **web:** quiet the board, feature cards, start page and new thread ([#40](https://github.com/ANT1OFF/gram/issues/40)) ([b92b682](https://github.com/ANT1OFF/gram/commit/b92b6822e2805bfa78918c80446df1cbc1cc58b3))
* **web:** quieter transcript and plan strip ([#39](https://github.com/ANT1OFF/gram/issues/39)) ([e7f4921](https://github.com/ANT1OFF/gram/commit/e7f4921e4150f0de6464e8865aad164f0907f402))
* **web:** show a setting's help on its label, not a ? beside it ([#41](https://github.com/ANT1OFF/gram/issues/41)) ([61c082f](https://github.com/ANT1OFF/gram/commit/61c082f7b6b66697c24ea2b7703b98479d341160))


### Bug Fixes

* close cancelled launches and retain undelivered Codex approvals ([#38](https://github.com/ANT1OFF/gram/issues/38)) ([450b270](https://github.com/ANT1OFF/gram/commit/450b27069bd0210fe0d86887029a3bca6b130efe))
* keep the fake agent out of shipped apps, and drop Grok ([#48](https://github.com/ANT1OFF/gram/issues/48)) ([0d72b19](https://github.com/ANT1OFF/gram/commit/0d72b19295a70b184a19059e642fadb45e1950e0))
* merge_when_ready goes by the base branch's tip, not the PR's recorded base ([#47](https://github.com/ANT1OFF/gram/issues/47)) ([e1d8fc7](https://github.com/ANT1OFF/gram/commit/e1d8fc7eba5a999da4285cf85f8095fecf55067c))
* preserve branch identity during cleanup and worktree placement ([#35](https://github.com/ANT1OFF/gram/issues/35)) ([a0277c7](https://github.com/ANT1OFF/gram/commit/a0277c7a99c137479265c757783d3bcfcda237d4))
* protect stacked branches and skip prunable worktrees ([#44](https://github.com/ANT1OFF/gram/issues/44)) ([59a95ad](https://github.com/ANT1OFF/gram/commit/59a95adf5f9ff21936eb4f2783f4268e948d1307))
* settle the two flaky tests holding main CI ([#59](https://github.com/ANT1OFF/gram/issues/59)) ([86def63](https://github.com/ANT1OFF/gram/commit/86def63ec0a23ba3d3359194b8f3d892006ff032))
* **web:** catch up after the event feed or a terminal reconnects ([#36](https://github.com/ANT1OFF/gram/issues/36)) ([f159fb9](https://github.com/ANT1OFF/gram/commit/f159fb90f0e7679ad9a5030ac0b243e00344096c))
* **web:** Light first paint, IME composition, held approvals and smaller defects ([#45](https://github.com/ANT1OFF/gram/issues/45)) ([cb44d7e](https://github.com/ANT1OFF/gram/commit/cb44d7e84a604e6a80399e5bd4be7d6cc8e18fcb))
* **web:** mark the selected segment on a card as well as the page ([#33](https://github.com/ANT1OFF/gram/issues/33)) ([d039784](https://github.com/ANT1OFF/gram/commit/d039784cf854421910fefba1b6a5373ea7392abf))
* **web:** one needs-you count, and Quiet shows solo threads' asks ([#42](https://github.com/ANT1OFF/gram/issues/42)) ([4f1c46d](https://github.com/ANT1OFF/gram/commit/4f1c46d289b28fae9880eb635399e182c4b570f5))

## [1.2.2](https://github.com/ANT1OFF/gram/compare/v1.2.1...v1.2.2) (2026-10-27)


### Bug Fixes

* **ci:** classify from the event's merge commit ([#30](https://github.com/ANT1OFF/gram/issues/30)) ([31b643a](https://github.com/ANT1OFF/gram/commit/31b643a40b9fe9ca969c2845a03a0d9c2ddb2c44))
* **test:** make CI warnings mean something ([#28](https://github.com/ANT1OFF/gram/issues/28)) ([dd3a0a2](https://github.com/ANT1OFF/gram/commit/dd3a0a2d5614fbfbe69a31c77eb66d616a7bdfa3))
* **web:** show a merged PR once, its row carrying the worktree cleanup ([#31](https://github.com/ANT1OFF/gram/issues/31)) ([68561d4](https://github.com/ANT1OFF/gram/commit/68561d423978aaefc60b5f6b7eabe3ea8b02d47a))


### Performance Improvements

* **ci:** run only what a change can affect ([#25](https://github.com/ANT1OFF/gram/issues/25)) ([9a89cea](https://github.com/ANT1OFF/gram/commit/9a89ceae36ed0d15442b85f0d3f7e9e3abf543f5))

## [1.2.1](https://github.com/ANT1OFF/gram/compare/v1.2.0...v1.2.1) (2026-10-26)


### Bug Fixes

* **deps:** keep bun.lock free of the release-please annotation so Dependabot can read it ([#22](https://github.com/ANT1OFF/gram/issues/22)) ([145c2b7](https://github.com/ANT1OFF/gram/commit/145c2b738832de0d6950d6e07f2ba6bbaceb1533))
* keep a worker's failing checks out of Needs you ([#23](https://github.com/ANT1OFF/gram/issues/23)) ([f9c51b1](https://github.com/ANT1OFF/gram/commit/f9c51b1f79b1b978b9338e89878bb69b83710cb3))
* remove polynomial regexes and incomplete sanitization flagged by CodeQL ([#15](https://github.com/ANT1OFF/gram/issues/15)) ([9bd5b1c](https://github.com/ANT1OFF/gram/commit/9bd5b1ca2879549b3488974a48cb93b8f04d20fc))
* **test:** give the limit-wait tests fixed thread ids so no resume jitter is 0 ([#24](https://github.com/ANT1OFF/gram/issues/24)) ([001d088](https://github.com/ANT1OFF/gram/commit/001d088bdf6c1958f39a3faccb42d291e689ed62))


### Performance Improvements

* **ci:** shard Vitest and e2e across more runners, package macOS in parallel ([#20](https://github.com/ANT1OFF/gram/issues/20)) ([c70f601](https://github.com/ANT1OFF/gram/commit/c70f601a3bb150bbe3e19fa46c1cd5b62fda922d))

## [1.2.0](https://github.com/ANT1OFF/gram/compare/v1.1.0...v1.2.0) (2026-10-26)


### Features

* a New menu at the overview's + for tasks, workers, one-off threads and workspaces ([#10](https://github.com/ANT1OFF/gram/issues/10)) ([d651faa](https://github.com/ANT1OFF/gram/commit/d651faaefebaa4e781d9c2d69050ae9a05992039))


### Bug Fixes

* keep a tall approval card's buttons above the composer ([#6](https://github.com/ANT1OFF/gram/issues/6)) ([50c26eb](https://github.com/ANT1OFF/gram/commit/50c26eb56b8ce711f781ada2bd8e6364c6b2e518))
* keep the sidebar header clear of macOS's window buttons at any zoom and in full screen ([#8](https://github.com/ANT1OFF/gram/issues/8)) ([dc3d62e](https://github.com/ANT1OFF/gram/commit/dc3d62e2cbcdec1c8bb157738edf1a16f4a5e45a))
* keep the update check from downloading Electron and the codex fixture from losing its release ([#9](https://github.com/ANT1OFF/gram/issues/9)) ([7c931f4](https://github.com/ANT1OFF/gram/commit/7c931f46f2a563bb1cf2d74384da14985dd410a9))

## [1.1.0](https://github.com/ANT1OFF/gram/compare/v1.0.0...v1.1.0) (2026-10-26)


### Features

* let agents create and update workspaces with the user's approval ([#4](https://github.com/ANT1OFF/gram/issues/4)) ([3cbb9cb](https://github.com/ANT1OFF/gram/commit/3cbb9cb88cd54eb052f6c6f06c004386c78e9dcf))

## 1.0.0

Gram's first release: a desktop app for developers who run their own installed Claude Code and
Codex CLIs on their own subscriptions.

* **Your own agents.** Gram runs the Claude Code and Codex command-line tools you install, signed
  in with your own subscription. It has no account of its own and sends no telemetry.
* **Workspaces that plan and delegate.** Pick one or more repositories and say what to work on. An
  orchestrator plans the work and starts workers, each on its own branch in a git worktree.
* **Autonomy you choose.** Supervised, Publish or Full decides what agents may do without asking:
  pushing, opening pull requests, merging.
* **Needs you.** Questions, approvals and waits from every workspace collect in one place.
* **The Board.** A workspace's threads and pull requests, with their checks, reviews and merge
  readiness, read through the GitHub CLI.
* **Usage.** Your five-hour and weekly Claude and Codex limits, read from the installed tools.
* **Signed macOS builds** for Apple silicon that update in place from this repository's releases
  when you ask them to.
