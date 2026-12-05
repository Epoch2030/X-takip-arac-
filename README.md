# X Verified Follow (X Verified Takip)

![Chrome Extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)
![Version](https://img.shields.io/badge/version-2.1.0-blue)

**A Chrome extension that follows the verified followers of X (Twitter) accounts you choose: in priority order, within daily and hourly limits, separately for each of your X accounts.**

Growing an X account in a niche usually means following people who already follow the accounts you care about. This extension does that slowly and predictably: it walks the follower lists of your target accounts, picks only verified users and follows them with randomised delays and hard limits.

> The extension's interface is in Turkish.

## Features

- **Verified-only**: follows only verified accounts from each target's follower list
- **Priority queue**: target accounts are processed top to bottom; reorder with ↑ ↓, remove with ✕, or skip the current one with ⏭
- **Multiple X profiles**: each of your X accounts has its own target list, settings, counters and progress. Copy one profile's setup to another in one click
- **Account safety check**: if a different X account is logged in than the selected profile, it stops and warns instead of following
- **Rate limits and human-like pacing**
  | Setting | Default |
  |---|---|
  | Daily follow limit | 150 |
  | Hourly follow limit | 25 |
  | Delay between follows | 45 to 120 s, randomised |
  | Pause when X refuses a follow | 3 h |
  | Re-check finished lists for new followers | every 6 h |
- **Smart list handling**: detects the end of a list (no new people for 15 s, adjustable) and moves on. Keeps scanning during waits so no time is wasted
- **Resilient**: runs in its own window, reopens it within a minute if closed and resumes where it left off after Chrome restarts
- **At-a-glance status**: the toolbar badge shows today's follow count (blue: running, orange: waiting or warning)

## Installation

1. Download or clone this repository
2. Open `chrome://extensions` in Chrome
3. Turn on **Developer mode** (top right)
4. Click **Load unpacked** and select the `x-verified-takip` folder (the one that contains `manifest.json`)
5. Pin the extension from the puzzle icon in the toolbar

To update, replace the files in the same folder and click the reload (⟳) icon on the extension card.

## Usage

1. Log in to X with the account you want to grow
2. Open the extension panel and select (or add) the same account at the top
3. Add the target accounts whose verified followers you want to follow
4. Press **Başlat** (Start)

The extension opens a separate working window. Keep it open and not minimised; use another window to browse X. **Durdur** (Stop) stops it and **Şimdi devam et** (Continue now) ends a wait manually.

Full Turkish setup notes are in [`x-verified-takip/KURULUM.txt`](x-verified-takip/KURULUM.txt).

## How it works

| File | Role |
|---|---|
| `manifest.json` | Manifest V3 configuration: `storage` and `alarms` permissions, runs only on `x.com` and `twitter.com` |
| `background.js` | Service worker: scheduling, limits, working window and state |
| `content.js` | Runs on X pages: reads follower lists and performs follows |
| `shared.js` | Shared defaults, profile and state helpers |
| `panel.html` / `panel.js` / `panel.css` | Control panel UI |

All data stays in Chrome's local storage. No servers, no external APIs, no tracking.

## Disclaimer

Automated following may be against X's rules and can lead to restrictions on your account. The default limits are deliberately conservative, but you use this extension at your own risk.
