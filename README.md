# SpotifyFairQueue

**Only the host needs Spotify Premium.** Guests can search for music and queue songs in their browser without a Spotify account or the Spotify app. To join, they connect to the host’s Wi-Fi and scan a QR code or open the guest address in their browser. They’ll see the active party and can join with a nickname.

FairQueue gives everyone a turn by default. The host runs FairQueue on a computer with Node.js 24 or newer and chooses one Spotify device to play the music for the room.

Inspired by [FairQueue for Spotify Jam](https://github.com/CloudCorpRecords/fairqueue) by Rene Turcios.

**AI disclosure** — Spotify FairQueue was created with GPT 6.3 Astra.

## Demo screenshots

| Host dashboard | Room display |
| --- | --- |
| [![Host dashboard with playback controls, queue and participant list](docs/screenshots/host.png)](docs/screenshots/host.png) | [![Room display showing the current song, upcoming requests and invitation QR code](docs/screenshots/display.png)](docs/screenshots/display.png) |

| Guest queue on mobile | Adding a song on mobile |
| --- | --- |
| [![Sam’s queue showing the estimated wait for Late Checkout](docs/screenshots/guest.png)](docs/screenshots/guest.png) | [![Demo song picker showing available tracks and songs already queued](docs/screenshots/add-song.png)](docs/screenshots/add-song.png) |

Select a screenshot to enlarge it. The QR codes use an example address.

## Try it without Spotify

Use Node.js 24 or newer. From the project directory run

```sh
npm ci
npm run demo
```

1. Open the [host dashboard](http://127.0.0.1:27173/host) on the host computer.
2. Select **Display** in the top right of the host dashboard or the guest page before joining to open the room display in a new tab. On another device on the same network, open the guest address and select **Display** without joining. Choose **Fullscreen** for a shared screen. On the host dashboard and room display, use the QR button and participant count to show or hide the invitation and guest list independently.
3. Scan the QR code under **Join**. Select the code to enlarge it and reveal the guest address. On the host computer, click that address to join in a new tab. Use a separate browser profile for each participant.
4. Enter a nickname and select **Join party**. Open **Add song** and choose an available demo track. Select **My songs** to filter the queue and history, or **All songs** to see everyone’s songs. Skip a track from the host dashboard to see all three views update.

On wide screens, the host dashboard and room display show two queue columns below the player. Read down the left column first, then the right. The Guests list and QR code share the right sidebar.

The room display shows the next songs that fit on screen and adjusts when the window changes size. The count beside **Next up** includes the entire queue. Scroll the guest list to see more guests. The host dashboard and guest pages show the full queue.

Demo mode is silent. **Living Room** is a simulated speaker. The demo uses fictional tracks, original vector covers and simulated progress. About every 75 seconds, a simulated guest requests a song if one is available. Click **Auto requests on** above the host queue to turn this off. Demo data lives in memory and resets when you restart. Stop the server with Ctrl+C before switching modes.

## Play through your Spotify account

On the host computer, run `npm ci` in the project directory if you skipped the demo setup. Sign in to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) with the host’s Premium account and create a Personal app with Web API access.

1. Add this exact redirect URI in the Developer Dashboard under your app’s settings and save it.

   `http://127.0.0.1:27173/auth/spotify/callback`

2. Copy `.env.example` to `.env` once and edit `.env` to set `SPOTIFY_CLIENT_ID` to your app's client ID. OAuth uses PKCE. No client secret is needed. Start the server from the project directory.

   ```sh
   npm start
   ```

3. Open [Host](http://127.0.0.1:27173/host) using the explicit loopback address. On first use, choose **Log in to Spotify** and grant access.
4. Start a song in Spotify on the desired device. Private Session is optional and detected automatically. Clear any unwanted songs from Spotify’s manual queue so they don’t play ahead of guest requests.
5. Click **Choose playback device**, select the active device, name the party and click **Start party**. FairQueue submits one request at a time to Spotify’s queue.
6. Have a guest scan the QR code under **Join** or select the code to reveal the guest address. Ask them to choose a nickname and select **Join party**. In **Add song**, type at least three characters of a title or artist. The search starts after a 900 ms pause. Press **Search** for an immediate lookup or a two-character query. Press **Load more songs** for the next ten Spotify results. If Spotify omits the next-page link, **Check for more songs** lets you try another page. Multiple releases of the same recording appear once. Choose **+** beside a result to queue it. Alternatively, in Spotify choose **Share → Copy link** on a track, paste the link in the same field and press **Search** to preview it. For a public user-created playlist, paste its link and press **Search** to browse the songs. Filter loaded songs by title or artist, choose **Load more songs** for the next page, or press **Back** to search Spotify again. Only songs you select with **+** enter the queue. Standard open.spotify.com links and `spotify:track` and `spotify:playlist` URIs are supported. Shortened links, albums, private playlists and Spotify editorial playlists are unsupported.
7. For a first live check, have two guests request different songs. Once the first request is locked, skip the original song from the host dashboard. Check that the first request plays with the correct guest’s name and that the second request becomes locked. Try pausing and resuming, then let the first request finish to check the transition.

Spotify authorization covers playback state, currently playing, playback control, creating private playlists for exports, and reading and changing the host’s Liked Songs. The host’s Now Playing heart checks each new song and toggles its saved status. Guests can’t access the host’s library or stream audio through FairQueue. Follow [Spotify's personal app access rules](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers) and [developer policy](https://developer.spotify.com/policy). Use on a trusted private network for personal listening.

## Staying signed in

After you log in, FairQueue encrypts the Spotify refresh token and selected device ID in `data/spotify-login.enc` using Node’s built-in AES-256-GCM support. The short-lived access token stays in memory. Ending a party keeps the host signed in.

When the server restarts, it reconnects to Spotify and restores the last selected device if available. It won’t transfer playback automatically. If you’re playing music on another device, select it on the dashboard.

- **Key storage** — FairQueue generates a random key in `.spotify-fairqueue/login.key` under the account’s home directory. Keep this key private and separate from backups of `data/`. Anyone who can read both files can recover the login.
- **Containers and services** — Set `FAIRQUEUE_KEY_FILE` in `.env` to a persistent file path outside `data/` if the server has no persistent home directory. The server needs write access to create the key on first login and read access afterward. Persist the data directory too.
- **Recovery** — If the host is offline, reconnect and choose **Retry saved login**. If the key is lost or the Spotify client ID changes, log in again.
- **Sign out** — Use **Settings → Disconnect Spotify** to delete the encrypted login. The key stays in place for future logins.
- Spotify can require a [new login](https://developer.spotify.com/personal/documentation/web-api/concepts/refresh-tokens) when authorization expires or is revoked.

## Live search

FairQueue caches up to 100 searches across the room for up to five minutes and runs up to two Spotify searches at a time. Playback controls run separately. Typing can trigger up to 40 uncached searches per minute across the room. Pressing **Search** bypasses this local limit. Spotify’s rate limits still apply. The app respects the server’s retry delay and never retries a search on its own.

## During the party

**Next up** combines guest requests and Spotify songs in expected playback order on the host, guest and display pages. Songs marked **Spotify** are read-only. FairQueue marks songs ahead of the locked request **Manually queued** based on their position because Spotify does not report how they were added. These songs count toward guest positions and wait estimates.

FairQueue submits one request at a time. Pending requests appear in fair rotation after the locked song, followed by up to ten more Spotify songs. The list updates as Spotify reports changes, including during Private Session. Previewing a Spotify song takes no turn and adds nothing to history or exports.

- **Automatic fair rotation** gives priority to guests who haven’t had a turn in the current round. It preserves each guest’s song order and avoids consecutive turns whenever another guest has a pending request. New guests can enter the current round. A locked song counts as a turn. With rotation off, FairQueue takes the first pending request. Positions and wait times can change.
- **Reordering** works in the full queue and in **My songs**. Drag the six-dot handle beside the song number to another one of your slots, tap it to choose a position, or focus it and use the up and down arrow keys. Locked requests stay put. To remove an unlocked song, select the red **×** and confirm the song title and artist.
- **Accent color** can be changed in **Settings** using the six swatches below the party name. Choose green (the default), purple, pink, gold, blue or teal. The host, guest and room display pages update immediately.
- **Host settings** default to 15 requests per person including the locked song, a 10-minute track limit and a 60-minute repeat cooldown. Fair rotation and duplicate protection start enabled. Explicit tracks are allowed. The host can change these settings during the party. Use **Lock joins** to stop new people entering. Removing a participant clears their pending requests and frees their nickname. While joins are open, anyone can claim it, including the person you removed.
- **Spotify queue** holds at most one outstanding FairQueue submission in normal operation. Spotify's [queue endpoint](https://developer.spotify.com/personal/documentation/web-api/reference/add-to-queue) cannot undo it. Clearing requests or ending the party leaves that song in Spotify. When requests run out, what plays next depends on Spotify’s queue and playback settings.
- **Vote to skip** lets each joined guest vote once per song and undo their vote before it passes. Guests and the host see the live count. The room display shows it only while there are votes. The host dashboard and room display mark each voter with a yellow **Skip** badge in the **Guests** list. By default, more than 50% must agree (3 of 5 or 3 of 4). In **Settings**, the host can disable voting or choose a whole percentage from 0 to 100. Votes must exceed the percentage, except that 100% requires everyone. At 0%, one vote is enough. The host can always skip directly.
- **Nicknames** can be changed by tapping your name or avatar in the header. The host can rename any guest by selecting their name under **Guests**. Renaming keeps your requests, place in the rotation and vote. Your old nickname becomes available immediately.
- **Quit** removes your vote and unlocked requests. You can reuse your nickname if joins are open. Closing a tab or locking a phone leaves you in the count until you quit or the host removes you. Removing someone or lowering the threshold can make a vote pass immediately. Votes reset when the song changes or voting is disabled. Demo participants count too, so lower the percentage to test with one browser.

- **Settings → Spotify API usage** shows the host the total Web API requests for the current or most recent party, grouped by method and endpoint. The 429 column counts rate and quota limit responses. Counts include failed attempts and exclude cached results, local rejections and login token requests. They survive restarts and reset when a new party starts.
- **Playback polling** normally runs every 10 seconds and speeds up to every 2 seconds in the last 15 seconds of a song or while confirming a reservation during playback. Paused playback uses 15 seconds. Private Session checks every 10 seconds, or every 4 seconds while confirming a reservation. When Spotify hides the track, FairQueue reads the queue on each check and reuses the device check for up to 30 seconds. Track changes, missing reservations, queue writes and playback commands trigger fresh player checks. External volume changes or leaving Private Session may take about 30 seconds to appear. With no browsers connected, the interval can reach 30 seconds. Spotify queue previews are cached for 30 seconds, with fresh checks for track changes and reservation recovery.
- **Playback controls** refresh after Spotify has had time to apply a command. If Spotify refuses an action, check its reported reason and verify that the selected device is active. FairQueue never automatically repeats a skip.
- **Private Session** is detected automatically on the selected active Spotify device. FairQueue reads the current song from Spotify’s queue when the player hides it. The song is still visible to guests and on the display. The host gets a single Play/Pause button. When Spotify hides playback status, FairQueue uses the available controls and the last accepted command to decide what to try. If neither gives a clue, it tries Pause first. After a 403 it tries the opposite command once if the same active device allows it. Progress and wait estimates disappear because Spotify can hide playback timing and pause status. FairQueue can reserve the next song even while paused. FairQueue uses track IDs and recording metadata to detect changes, so consecutive repeats can be missed and skips made outside FairQueue may count as completed songs.
- **Automatic recovery** keeps the locked request in its turn, even if a different song starts or the host closes the browser. FairQueue checks Spotify’s queue periodically and when playback changes. If another song is ahead, FairQueue lets it play. If the request disappears, FairQueue adds it back without interrupting playback. To change playback devices, select the active one on the host dashboard.
- **Delivery status** appears under the locked song on the host dashboard while FairQueue adds, checks or restores a request or waits for Spotify. Once Spotify confirms the request, its row shows its place in **Next up**. If Spotify rejects a request and confirms the song is unplayable, FairQueue restores the guest’s turn and lists the request under **History → Unavailable requests**. It stays out of playlist exports.
- **History** shows tracks FairQueue recorded as completed, newest first, including repeats and songs started outside FairQueue. Detected skips are hidden but still count toward the repeat cooldown.
- **History → Clear history** lets the host clear past plays, skipped songs and unavailable requests. This resets repeat cooldowns and removes past plays from participant totals. Both playlist options start fresh with the next song to finish. Playback, queued requests and previously saved Spotify playlists stay unchanged.
- **Settings → Save as playlist** creates a new private playlist named after the party each time. Choose **FairQueue requests only** or **All songs, including Spotify playback**. Both options save finished songs in first-play order, once per Spotify track ID. Skips and the current song are excluded.
- On the host dashboard, **Clear queue** removes unlocked requests. **End session** offers to save a playlist if Spotify is connected and at least one song has finished. If saving fails, the session stays open. With Spotify connected, **Export last party** remains available for a session with completed songs until you start a new one.
- **Restart** preserves the live room, full session history and pending requests in `data/fairqueue.sqlite`. Guest identity uses a 24-hour browser cookie. Stopping the server and removing the database clears party data and leaves the saved Spotify login intact.

### How retries work

After a submission or timeout, FairQueue waits at least 10 seconds before counting missing queue entries. It needs two consecutive queue reads that agree with current playback and show the request missing. Failed reads never count. Repeated attempts increase the wait to 20, 40 and then 60 seconds. Spotify’s rate limits can extend the wait. Restarting FairQueue preserves the lock and retry timing.

These checks reduce the chance of duplicates. Spotify can still report a delayed queue update, and songs that start and finish between polls can go undetected. Identical recordings and manual seeks can also make attribution and skip detection approximate.

## Host and network setup

Keep the host computer awake during a party. Allow incoming Node.js connections on your private network if your firewall prompts you. The server listens on all IPv4 interfaces, using port 27173 by default. Host controls require a loopback connection and a local session cookie. FairQueue hosts one party at a time. The guest URL and QR code stay the same as long as the host’s LAN address and port stay the same. Anyone who can reach the server can open `/display` to see current playback, upcoming tracks, participant names and request counts, even when joining is locked. Guests must join to request songs or view history. LAN traffic is plain HTTP. Keep the port off the public internet.

If the phone cannot join, check that it is on the same Wi-Fi and that client isolation is off. Compare the printed address to the host computer’s Wi-Fi IPv4 address. Set `LAN_IP` in `.env` and restart if a VPN or another interface was selected. If you change `PORT`, use the new port in the host and display URLs. FairQueue uses that port in its [loopback redirect URI](https://developer.spotify.com/personal/documentation/web-api/concepts/redirect_uri) automatically.

## Development

```sh
npm test
```

The tests use Node's test runner, Fastify injection and simulated Spotify responses. They do not require credentials or change real playback.

- `src/party.js` handles requests, rotation, reservations and history.
- `src/search.js` shares searches, caches results and limits automatic requests.
- `src/tracks.js` matches requests to Spotify recordings.
- `src/credentials.js` encrypts and restores the host login separately from the party database.
- `src/spotify.js` handles PKCE, tokens, devices, playback polling, reservations and export.
- `src/server.js` serves the UI, serializes actions, persists the live room as a SQLite snapshot and sends updates over Server-Sent Events.
- `src/demo.js` supplies the simulated party.
- `public/` contains the three browser views. No frontend build is required.
