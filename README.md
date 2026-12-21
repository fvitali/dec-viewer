# DEC Viewer

DEC Viewer is a web interface for trying the **DEC reasoner** (Doxastic, Epistemic, and Conjectural) on small RDF
datasets. You write or pick an example, load it, and the page shows what the reasoner derives: the cognitive worlds,
what each world receives from the others (permeation), which worlds disagree with reality (delusional worlds) and which
cite themselves (circular worlds).

The viewer does not reason by itself. It is a small Node.js server that serves the page and forwards SPARQL requests to
an Apache Jena Fuseki server running the [`dec-reasoner`](https://github.com/fvitali/dec-reasoner). The reasoner,
and what DEC means, are explained in its README.

A live demonstrator is available at <https://w3id.org/conjectures/dec>.

The project is part of the work described in:

> Fabio Vitali and Valentina Pasqual, *Provenance-Enhanced Statements in Knowledge Graphs*,
> arXiv:2606.15246, 2026. <https://arxiv.org/abs/2606.15246>

This branch holds **version 2.0** of the viewer, which works with the reasoner 2.0. The previous version (the one of
the paper, for the reasoner 1.0) is available with the tag `v1.0` (see
[Differences from the previous version](#differences-from-the-previous-version)).

## Contents

- [Requirements](#requirements)
- [Installation and start](#installation-and-start)
- [Connecting the reasoner](#connecting-the-reasoner)
- [A first guided tour](#a-first-guided-tour)
- [Configuration](#configuration)
- [One dataset per session](#one-dataset-per-session)
- [Tests](#tests)
- [Repository layout](#repository-layout)
- [Differences from the previous version](#differences-from-the-previous-version)
- [Citation and license](#citation-and-license)

## Requirements

| | |
|---|---|
| Node.js | 22 or later. Verified with 22.24.0 and 24.22.1 (npm 11). Older versions are not supported (`npm test` needs the glob support of `node --test`, which came with Node 21). |
| A DEC reasoner 2.0 | Apache Jena Fuseki 5.1.0 with the DEC jar, running on the **same machine** as the viewer. Follow the Quick start of the [`dec-reasoner`](https://github.com/fvitali/dec-reasoner) README: it takes a JDK 17 or later, Maven and git, and ends with a server on `http://localhost:3030`. |
| A browser | Any recent one. |
| Internet access | At the first load the page takes fonts (Google Fonts) and icons (unpkg) from a CDN, and `npm ci` takes the packages from the npm registry. Without the fonts and icons the page stays usable, with the default fonts. |

The server listens on all the network interfaces of the machine (port 3000 by default) and has no login: use it on a
trusted network or put a reverse proxy in front of it.

## Installation and start

First start the reasoner as described in the README of `dec-reasoner` and leave it running (see
[Connecting the reasoner](#connecting-the-reasoner)). Then, in another terminal:

### macOS and Linux

```bash
git clone https://github.com/fvitali/dec-viewer.git
cd dec-viewer
npm ci
npm start
```

### Windows (PowerShell)

Install Node.js and git once, if you do not have them (then close PowerShell and open a new window):

```powershell
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Git.Git -e
```

```powershell
git clone https://github.com/fvitali/dec-viewer.git
cd dec-viewer
npm.cmd ci
npm.cmd start
```

On Windows write `npm.cmd` and not `npm`: with the default security settings PowerShell refuses to run `npm.ps1` ("running
scripts is disabled on this system"). If you prefer to write `npm`, run once
`Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`.

### The first start

The server prints

```text
Server is running at http://localhost:3000
```

Open <http://localhost:3000>. The page that opens is the viewer (the "Atlas" interface). If the reasoner is not running
you can still read the page, but the first Try or Add data answers with an error that says that reasoner 2.0 is not
responding.

To stop the server press Ctrl-C. To use another port:

```bash
PORT=3001 npm start                # macOS and Linux
```

```powershell
$env:PORT = "3001"; npm.cmd start  # Windows (PowerShell)
```

## Connecting the reasoner

The viewer talks to two **engines**, both optional to start but only one needed:

| Engine | What | Default address | Needed? |
|---|---|---|---|
| `2.0` | the DEC reasoner 2.0 in Fuseki 5.1.0 | `http://localhost:3030` | yes: it is the default engine |
| `1.0` | the DEC reasoner 1.0, the version of the paper | `http://localhost:3031` | no |

The addresses, the labels shown in the page and the default engine are in `engines.json`, next to `server.js`:

```json
{
  "default": "2.0",
  "engines": {
    "1.0": { "url": "http://localhost:3031", "label": "1.0" },
    "2.0": { "url": "http://localhost:3030", "label": "2.0", "perSessionDatasets": true }
  }
}
```

**Engine 2.0.** Start Fuseki exactly as in the Quick start of the `dec-reasoner` README (the DEC jar before
`fuseki-server.jar` on the classpath, `--config=` pointing to the `config.ttl` of that repository). Nothing else is
needed: the viewer works with that configuration as it is, with the dataset `/dec` that it defines.
The viewer uses two things of that Fuseki:

- the dataset `/dec` and its endpoints `sparql` and `update`;
- the **administration API** of Fuseki (`/$/datasets`, `/$/stats`, `/$/server`) to create and remove one dataset for each
  browser (see [One dataset per session](#one-dataset-per-session)). Fuseki 5.1.0 started as above lets only the **same
  machine** use it: the file `run/shiro.ini`, which Fuseki creates in the folder from which it is started, contains
  `/$/** = localhostFilter`. So the viewer and Fuseki must run on the same machine. If they cannot, either change the
  rules of `run/shiro.ini`, or start the viewer with `PER_SESSION_DATASETS=false`: then every visitor uses the same dataset
  `/dec` and the administration API is not needed.

**Engine 1.0** is optional. It is the old reasoner (Jena and Fuseki 4.8.0), kept so that the same data can be compared on
the two versions: the switch *Reasoner 1.0 | 2.0* is in the About window of the page. To have it, build the tag `v1.0` of
`dec-reasoner` and start it on port 3031 (`--port=3031`) with a dataset named `dec`, which is what the configuration of that tag defines (see the README of that tag). If you do not have it
nothing breaks: the page starts and works with the 2.0, `GET /engines` still lists both, and choosing 1.0 gives an error
message in the page ("Reasoner 1.0 is not responding") and changes nothing else.

Another address or default can be set without editing the file, with environment variables (they win over the file):

| Variable | Overrides |
|---|---|
| `FUSEKI_URL` | address of engine 2.0, for example `http://localhost:3040` |
| `FUSEKI_URL_V1` | address of engine 1.0 |
| `DEFAULT_ENGINE` | default engine, `1.0` or `2.0` |
| `ENGINES_FILE` | path of another engines file (default `engines.json` next to `server.js`) |
| `PER_SESSION_DATASETS` | `true` or `false`: overrides `"perSessionDatasets"` of engine 2.0 |

A missing or malformed `engines.json` stops the server at start with a message that says what is wrong.

## A first guided tour

With the reasoner and the viewer running, open <http://localhost:3000>.

1. The page has two sides: on one side the actions (five numbered chapters: About, Introduction, Examples, Append data,
   Query data), on the other the answer. On a narrow screen the two sides are shown one at a time with the buttons
   *Actions* and *Result* at the top.
2. Open the chapter **03 Examples**. It has four sections; the first one, *Permeation and reasoning*, is open. Open the
   third one, *Nesting, counterparts, circularity and direct assessments*: it has eight
   examples, each with a **Try** and an **Edit** button. Find **Z11 - Is Moby Dick a fish?** and press **Try**. The story:
   everybody knows that Moby Dick is a whale; Alice follows Aristotle, who found that whales are mammals; Bruce believes
   that whales are fish; Brian only says that Alice is wrong.
3. **Try** loads the data (it empties your dataset first) and shows the answer of the reasoner. Above the answer there is
   the text of the example: *Moby Dick is a mammal in reality and in Alice's world. In Bruce's world he is a fish: that
   world disagrees with reality and is delusional. Brian's world has him only as a whale and is not delusional.* The
   answer itself says *from reasoner 2.0* and is grouped by world. Switch between the views *Grouped*, *Tabled* and
   *Raw* with the buttons above the answer, and use *Show / Hide* to write names in full, with prefixes or with labels, and
   to hide the RDFS/OWL axioms (the answer holds a few thousand statements, most of them axioms).
4. Check it with a query. Open **05 Query data**, write

   ```sparql
   SELECT ?world WHERE { ?world a dec:delusionalWorld }
   ```

   and press **Query dataset** (the prefixes `dec:`, `ex:`, `rdf:`, `rdfs:`, `owl:` ... are added for you; the **Prefixes**
   button shows them). The answer has one row, `ex:bruceView`. Then try

   ```sparql
   SELECT ?type WHERE { ex:MobyDick a ?type }
   ```

   which gives `ex:Mammal` and `ex:Whale` (what reality says), and

   ```sparql
   SELECT ?type WHERE { GRAPH ex:bruceView { ex:MobyDick a ?type } }
   ```

   which gives `ex:Fish` and `ex:Whale` (what Bruce's belief says). Moby Dick is a mammal for reality and a fish for
   Bruce, and since fishes and mammals are disjoint (a fact in the shared world), Bruce's world disagrees with reality.
5. Press **Edit** on the example, or open **04 Append data**: the data of the example are in a text box, in the TriG-like
   syntax of SPARQL Update (`INSERT DATA { ... }` is added around them). Change something (for example remove the line
   `ex:Mammal owl:disjointWith ex:Fish .`), press **Add data** and see the delusion disappear. "Clear dataset first" decides
   whether the data replace the previous ones or are added to them.

The other examples show circular worlds (P1, the liar; P2, the barber), agreement between worlds (A9), and the same
story with RDFS, OWL and SHACL (H9 to H12, Guernica and the Modigliani heads). The Introduction chapter explains the
vocabulary.

## Configuration

Environment variables of the server (all optional):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | port of the viewer |
| `FUSEKI_URL`, `FUSEKI_URL_V1`, `DEFAULT_ENGINE`, `ENGINES_FILE`, `PER_SESSION_DATASETS` | | see [Connecting the reasoner](#connecting-the-reasoner) |
| `MAX_SESSION_DATASETS` | `4` | number of session datasets alive at the same time |
| `SESSION_TRIPLE_BUDGET` | `2950` | explicit triples that all the session datasets share; `0` = no limit |
| `SESSION_TRIPLE_RESERVE` | `150` | triples kept for every place still free, so that a late visitor can run the examples |
| `IDLE_MINUTES` | `60` | inactivity after which a dataset is removed; also the life of the cookie |
| `EVICT_AFTER_MINUTES` | `10` | inactivity that allows an early removal when all the places are taken |
| `CLEANUP_INTERVAL_MINUTES` | `5` | period of the cleanup |

Set a variable for one run like this:

```bash
FUSEKI_URL=http://localhost:3040 SESSION_TRIPLE_BUDGET=0 npm start      # macOS and Linux
```

```powershell
$env:FUSEKI_URL = "http://localhost:3040"; $env:SESSION_TRIPLE_BUDGET = "0"; npm.cmd start   # Windows (PowerShell)
```

(In Windows PowerShell the variables stay set in that window until you close it or remove them with
`Remove-Item Env:FUSEKI_URL`.)

The texts of the page (introduction, examples, prefixes, labels) are files in `public/`: `examples.html`, `prefixes.txt`,
`labels.json`. The prefixes and the labels can also be edited in the page; those edits are kept in the local storage of
the browser.

## One dataset per session

With engine 2.0 each browser works on its own DEC dataset, so that loading data or emptying the dataset ("Clear dataset
first", Try) never affects another visitor. Engine 1.0 has a single shared dataset `/dec`, and the page says so.

- **Creation.** The dataset is created at the first Try, Add data or query, through the administration API of Fuseki
  (`POST /$/datasets`, with the description in `session-dataset.ttl`, which must keep the same `dec:` properties as the
  `config.ttl` of the reasoner). Its name is three random words (for example `castle-window-ribbon`), kept in the cookie
  `privateDataset` (HttpOnly, `SameSite=Lax`). Opening the page creates nothing.
- **Removal.** A dataset with no request for `IDLE_MINUTES` (60) is removed by a cleanup that runs every five minutes, and
  the cookie expires at the same time. If the dataset of a returning visitor has been removed, an empty one is created
  with the same name and the page says so. `DELETE /dataset` removes the dataset of the caller at once. The shared
  `/dec` is never touched.
- **Number of sessions.** At most `MAX_SESSION_DATASETS` (4) at the same time. When all places are taken, the one idle for
  longest is removed if it has been idle for at least `EVICT_AFTER_MINUTES` (10); otherwise a new visitor gets
  `503 Dataset capacity reached` with `Retry-After: 300` and a page message that asks to try again in a few minutes.
- **Budget of triples.** The explicit triples of all the session datasets together stay within `SESSION_TRIPLE_BUDGET`
  (2950), minus `SESSION_TRIPLE_RESERVE` (150) for every place still free. With the defaults the first visitor can load up
  to 2500 triples, and the biggest example has 103. The count is made on the text of the update, before anything is sent;
  an update over the budget gets `413 Dataset too large` with the number of triples still available, and nothing is
  loaded. The inferences of the reasoner are not counted. On a session dataset only `INSERT DATA`, `DELETE DATA`, `CLEAR`
  and `DROP` are accepted (any other update gets `400`), because the size of the others cannot be known beforehand. The
  engine 1.0 and `PER_SESSION_DATASETS=false` have no limit.
- **Why these numbers.** They were measured with Fuseki 5.1.0 and the DEC reasoner with a heap of 256 MB, which is small
  on purpose: the demonstrator runs on a small machine. A plain `java` command (as in the reasoner README) uses a fourth
  of the memory of your computer, so on a laptop you can raise the budget or set it to `0`; the reasoner computes
  everything when a query asks for it, so a very large dataset makes the answers slow.

The viewer notices when Fuseki is restarted (the datasets that were not deleted come back from its configuration,
empty) and tells the visitor that the dataset was recreated.

## Tests

```bash
npm test
```

Runs `node --test` on the files in `test/`: the engines file, the engine switch, the names, creation, cleanup, ceiling and
deletion of the session datasets, the budget of triples, the reading of the counterparts and the shape of the examples.
They need no Fuseki: a pretend Fuseki (`test/helpers/fake-fuseki.js`) answers in the formats of the real Fuseki 5.1.0, which
were verified on a real server. The tests use free ports and do not touch any server of yours. The run takes about ten
seconds.

## Repository layout

```text
dec-viewer/
├── server.js               Express server: static pages, /engines, POST /sparql, POST /update, DELETE /dataset
├── enginesConfig.js        reads and checks engines.json and the environment variables
├── engines.json            engines: addresses, labels, default
├── datasetName.js          names of the session datasets (three random words)
├── datasetRegistry.js      creation, cleanup, ceiling and deletion of the session datasets (administration API of Fuseki)
├── session-dataset.ttl     description of a session dataset, sent to Fuseki
├── tripleCount.js          counts the triples of an update from its text (budget of triples)
├── counterparts.js         reads the versions ("counterparts") of the worlds from the 2.0
├── package.json, package-lock.json
├── LICENSE, README.md
├── public/
│   ├── index.html          the page (the HTML and its data; styles and scripts are in the next three files, no framework)
│   ├── atlas.css           the styles of the page
│   ├── atlas.js            the behaviour of the page: state, rendering, requests to the server
│   ├── atlas-ui.js         the behaviour of the page: interface and events
│   ├── examples.html       the examples and the introductory text of each
│   ├── prefixes.txt        default prefixes
│   └── labels.json         default labels
└── test/                   npm test: *.test.js, helpers/fake-fuseki.js, fixtures/
```

The server answers:

| Route | Does |
|---|---|
| `GET /` | the page |
| `GET /engines` | default engine and labels of the engines, never their addresses |
| `POST /sparql` | `{ "query": "...", "engine": "2.0" }`: runs the query on the engine (and, for 2.0, on the dataset of the session) |
| `POST /update` | `{ "update": "...", "clearDataset": true, "engine": "2.0" }`: empties the dataset if asked, runs the update, and returns the whole content of the dataset read back |
| `DELETE /dataset` | removes the dataset of the session and the cookie |

`engine` is optional (the default engine applies); any value other than `"1.0"` and `"2.0"` gets `400`.

## Differences from the previous version

The previous version of the viewer, the one of the paper, is available with the tag `v1.0` (`git checkout v1.0`). It is for
the reasoner 1.0 only. This version:

- has a new interface, "Atlas", with chapters, examples organised in a tree of any depth, a *Show / Hide* panel, three
  views of the answer, a light and a dark theme and a layout that adapts to narrow screens; the old interface is not part of this
  repository;
- works with the reasoner **2.0** (nested worlds, counterparts, circles, SHACL), and keeps the 1.0 as an optional second
  engine, with a switch in the page and a separate database;
- gives each browser its own dataset on the 2.0 (the previous version had one dataset for all the visitors), with
  automatic cleanup, a ceiling on the sessions and a budget of triples;
- sends the queries and the updates to the reasoner in the body of the request, so that a load of thousands of triples
  does not exceed the limit on the length of the address;
- has automatic tests and a locked list of dependencies (`package-lock.json`: `npm ci` installs exactly what was tested).

## Citation and license

```bibtex
@misc{vitali_pasqual_2026_dec,
  title        = {Provenance-Enhanced Statements in Knowledge Graphs},
  author       = {Fabio Vitali and Valentina Pasqual},
  year         = {2026},
  eprint       = {2606.15246},
  archivePrefix = {arXiv},
  url          = {https://arxiv.org/abs/2606.15246}
}
```

The code is released under the MIT License (see [`LICENSE`](LICENSE)); the examples (`public/examples.html`) are licensed under Creative Commons Attribution 4.0 International (CC BY 4.0), <https://creativecommons.org/licenses/by/4.0/>.

Related project: the reasoner, [`dec-reasoner`](https://github.com/fvitali/dec-reasoner).
