<p align="center"><img src="build/icon.png" width="96" alt=""></p>

<h1 align="center">Pulse Test</h1>

<p align="center">Find out <b>why</b> your Wi-Fi lags, see <b>where</b> the lag starts on a map, and benchmark your PC.<br>One button. Plain-language answers. No account, no tracking.</p>

---

Most speed tests tell you a number. Pulse Test tells you **what is causing the lag** and **how to fix it**: a weak signal, a crowded channel, the 2.4 GHz band, a flaky link to the router, your provider, bufferbloat, slow DNS, or an app on your PC quietly eating bandwidth.

**Lag Map** follows the route to a game server router by router and draws it on a world map: which stretch adds the delay, whether it's your home, your provider, the hand-over between networks or the game's own network, and how much is simply distance.

It also has a simple **PC benchmark** (processor single and multi-core, memory and disk) with one score you can compare.

Windows · macOS · Linux.

## Screenshots

### Lag Map (new)

<table>
<tr>
<td width="50%"><img src="docs/lagmap-us.png" alt="Lag Map: route from Madeira to Virginia on a world map"></td>
<td width="50%"><img src="docs/lagmap-hops.png" alt="Lag Map: every router on the way, with its network and added delay"></td>
</tr>
<tr>
<td align="center"><sub>Madeira → Lisbon → London → New York → Virginia: 124 ms for 5,400 km is just distance</sub></td>
<td align="center"><sub>Every stop: where it is, who runs it, and how much delay it adds</sub></td>
</tr>
</table>

<sub>Real traces on Windows 11.</sub>

### Network test and benchmark

**macOS** (running natively on an Apple Silicon MacBook)

| Network | Computer |
|---|---|
| <img src="docs/mac-network.png" alt="Pulse Test network diagnosis on macOS"> | <img src="docs/mac-computer.png" alt="Pulse Test computer benchmark on macOS"> |

**Windows** (real Windows 11 laptop · i5-10300H)

| Network | Computer |
|---|---|
| <img src="docs/windows-network.png" alt="Pulse Test network diagnosis on Windows"> | <img src="docs/windows-computer.png" alt="Pulse Test computer benchmark on Windows"> |

<details>
<summary>More screenshots</summary>
<br>

| Start | Testing | Before the benchmark |
|---|---|---|
| <img src="docs/windows-start.png" alt="Start screen"> | <img src="docs/windows-testing.png" alt="Network test running"> | <img src="docs/windows-info.png" alt="Computer info"> |

</details>

## What the network test checks

| Step | What it measures | What it can tell you |
|---|---|---|
| Wi-Fi | Signal (dBm), band, channel, link speed, Wi-Fi standard, nearby networks | Weak signal, 2.4 GHz instead of 5 GHz, crowded channel (and which channel to switch to), old Wi-Fi standard |
| Router | Latency, jitter and loss between your PC and the router | Whether the problem is **inside your home** (Wi-Fi) |
| Internet | Latency, jitter and loss to 1.1.1.1 and 8.8.8.8 | Whether the problem is **after the router** (your provider) |
| DNS | Resolve time of your DNS vs 1.1.1.1 | Slow or failing DNS |
| This PC's traffic | Background throughput + apps known to use the network | Something on this PC downloading/uploading |
| Speed | Download, upload and **latency under load** | Bufferbloat: lag only when the line is busy |

Then it ranks the findings and shows the most likely cause first.

## How Lag Map works

1. **Route.** Runs the system `tracert` / `traceroute` (no admin rights) to the server you pick: a game region (Frankfurt, Paris, Ireland, London, Virginia, São Paulo), Cloudflare, Google, or any server you type.
2. **Measure.** Pings every router on the way 12 times, all at once. For the server itself it also tries real TCP connections, because many servers ignore pings.
3. **Place.** Looks up where each router is and which network runs it (ipwho.is, with fallbacks).
4. **Judge.** Compares each stretch with what the distance needs: light in fibre covers about 100 km per millisecond there and back, and real cables are never straight. Only delay **beyond** that counts as lag.

Some honest details, because routers are tricky:

- A router that is slow to **answer pings** but doesn't slow the traffic after it is shown as *only slow to answer pings*, not blamed.
- Packet loss only counts if it continues to the end of the route, and a single lost probe is ignored.
- Private addresses after your provider's first router are **inside your provider's network**, not your home.
- Router locations come from registries and are sometimes a head office far away. If a router answered faster than light could reach that place, its location is marked *(registered)* and left off the map.

## Privacy

Everything runs on your computer. Pulse Test has no servers, no accounts and no analytics. The only outside connections are the ones the test needs:

- `speed.cloudflare.com` for the download/upload test
- TCP handshakes to `1.1.1.1` and `8.8.8.8` for latency
- DNS lookups of a few well-known domains
- Lag Map only: traceroute and pings to the server you pick and the routers on the way, and a lookup of those router addresses (and your public address, for the "You" point) at `ipwho.is` (fallbacks: `ipapi.co`, `freeipapi.com`)

No admin rights are needed.

## Download

Grab the latest build from [Releases](../../releases):

- **Windows**: `PulseTest-x.y.z-portable.exe` (no install) or `PulseTest-x.y.z-setup.exe`
- **macOS**: `.dmg` (Apple Silicon and Intel)
- **Linux**: `.AppImage` or `.deb`

The builds are not code-signed yet, so Windows SmartScreen and macOS Gatekeeper will warn the first time. On Windows click *More info › Run anyway*; on macOS try to open the app once, then go to *System Settings › Privacy & Security › Open Anyway*.

## Notes per platform

- **Windows**: nearby networks are only visible when *Settings › Privacy & security › Location* is on (a Windows rule since 24H2). Without it the channel-congestion check is skipped. Signal in dBm is estimated from Windows' percentage.
- **macOS**: uses `system_profiler` for Wi-Fi details and `nettop` for per-app traffic. On recent macOS network names may show as hidden unless Location Services is allowed; channels and signal still work.
- **Linux**: needs NetworkManager (`nmcli`) for Wi-Fi details.

## Run from source

```bash
git clone https://github.com/XODpedro/pulse-test.git
cd pulse-test
npm install
npm start
```

Build installers for your current OS with `npm run dist` (or `dist:win`, `dist:mac`, `dist:linux`). Publishing a GitHub release (for example `v0.1.0`) builds all three on GitHub Actions and attaches the installers to that release.

## Project layout

```
src/
  main.js          Electron window + IPC
  preload.js       the small API the UI can call
  net/             network test (wifi.js, system.js, speed.js, diagnose.js)
                   Lag Map (trace.js: route, pings, analysis · geo.js: router locations)
  bench/           benchmark (index.js + worker.js)
  ui/              HTML/CSS/JS, strings in i18n.js, the map in lagmap.js
  ui/vendor/       d3-geo + topojson-client, Natural Earth 1:50m countries (public domain)
test/              parser tests with real netsh and tracert output, route analysis tests
```

All UI text lives in `src/ui/i18n.js`. Adding a diagnosis: add a rule in `src/net/diagnose.js` and its text in `i18n.js`.

## About the benchmark score

1000 points ≈ a recent mid-range laptop (8 threads, NVMe SSD). Twice the points = twice as fast. The score is a geometric mean of single-core, multi-core, memory and disk. It is meant for comparing machines with Pulse Test, not with other benchmark tools. Disk reads are shown but not scored, because the OS cache makes them unreliable.

## License

[AGPL-3.0](LICENSE) with an attribution requirement (see [NOTICE](NOTICE)): you can use, change and even sell it, as long as you keep the source open under the same license and keep the visible "Made by XODpedro" credit.

Made by **XODpedro**.
