# Run NoteSync on Cloudflare Pages

This is an option for people who have no machine for Docker and want a copy for themselves, their family or their team. The [README](../README.md) describes the way that NoteSync is meant to be run, with Docker, and nothing on this page changes it. Both ways use the same app.

Cloudflare Pages serves the app as static files, and a few small Functions do what the server does for the sign-in with Google. There is nothing to install and no command to run on your computer: Cloudflare builds NoteSync from your copy of the repository.

## What you get

Only what the [private mode](../README.md#if-several-people-use-it) of NoteSync does: the app, and sync with Google Drive. Everything about offering NoteSync to the public is missing, because the Functions have no code for it:

- No homepage, privacy policy or terms. `/` leads to the app.
- No plans, no Polar, no admin page. Everything is free and without a limit.
- Announcements work, if you set `ANNOUNCEMENT`.

Your notes are in your Drive and in your browsers, as always. Cloudflare keeps no data of yours, but it sees the requests, like every host does.

## 1. Create a Google client

Follow [If several people use it](../README.md#if-several-people-use-it) in the README. Choose **Personal mode**, which is for your own account, and enter this redirect URI:

```
https://<project>.pages.dev/api/auth/callback
```

`<project>` is the name of the Pages project from the next step. If you want to use your own domain, enter its address instead, and read [the notes](#notes) below.

## 2. Create the Pages project

In the Cloudflare dashboard, open **Workers & Pages**, choose **Create**, then **Pages**, and **Connect to Git**. Pick your copy of the repository and the branch, and use these settings:

| Setting                | Value                      |
| ---------------------- | -------------------------- |
| Framework preset       | None                       |
| Build command          | `npm run build:cloudflare` |
| Build output directory | `dist`                     |
| Root directory         | Leave it empty             |

Then add these under **Variables and Secrets**. Choose the type **Secret** for all but the last two, so that the dashboard does not show them again:

| Name                   | Value                                                                       |
| ---------------------- | --------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`     | From the Google Cloud console.                                              |
| `GOOGLE_CLIENT_SECRET` | The same.                                                                   |
| `SESSION_SECRET`       | Optional. A long random text. Without it, the client secret is used.        |
| `PUBLIC_URL`           | Optional. Only for your own domain: `https://notes.example.com`.            |
| `ANNOUNCEMENT`         | Optional. What everyone who uses this copy should know.                     |
| `NODE_VERSION`         | `24`. NoteSync needs Node.js 22.18 or newer, which is more than the default of some build images. |

Changing a variable takes effect with the next deployment. Click **Retry deployment**, or push a commit.

Cloudflare reads `functions/` from the repository, and `_headers` and `_routes.json` from the build. You do not need to do anything for them.

## 3. Check it

Replace the address with yours:

1. Open `https://<project>.pages.dev/healthz`. It says `ok`.
2. Open `https://<project>.pages.dev`. It leads to `/app`.
3. Click **Connect Google Drive** at the bottom of the sidebar, and allow the access. You come back to the app, and it says that it is synced.
4. Write a note, and look for it in the Drive of that account. Open NoteSync on a second device and see that it appears there too.

For a quick check of everything but the sign-in, there is a script that needs no Google account. It asks the project and prints what it finds:

```sh
node scripts/cloudflare-smoke.ts https://<project>.pages.dev
```

## What it costs

On Cloudflare's free plan, nothing:

- Static files, which are the app itself, are free, and there is no limit on them.
- Functions count as requests of Cloudflare Workers, of which the free plan has 100,000 a day. Each request may use 10 milliseconds of processor time. Waiting for Google does not count, and what the Functions compute is small, but that time was not measured.
- The Functions run only for the addresses in `_routes.json`: `/api/*`, `/healthz` and `/`. All other addresses, such as `/app`, the scripts and the fonts, are answered as static files, and do not count. A person who works all day causes about one request an hour, to renew the access to Drive, and a few when opening the app.
- The free plan allows 500 builds a month.

If you pass these limits one day, the requests to the Functions fail, and so does the sync. The app and the notes in the browser keep working.

## Notes

- **One address.** Google only sends people back to addresses that are in the client. Cloudflare also gives every branch and every deployment an address of its own, and you would have to enter each of them. Sign in on the address of the project, not on those of a preview.
- **Your own domain.** Add it to the project under **Custom domains**, enter its redirect URI in the Google client, and set `PUBLIC_URL`. Without `PUBLIC_URL`, NoteSync uses the address that the browser called, so it works on both.
- **Signing out.** Changing `SESSION_SECRET` signs out every browser, as in the Docker version. The cookies of the Docker version and of this one are made the same way, but there is no reason to move a browser from one to the other: each has its own address.
- **Unknown addresses.** The Docker version answers `/privacy`, `/terms` and unknown addresses with an error. Cloudflare answers them with the app, because a project without a `404.html` is treated as a single-page app.

## Keep it in step

The sign-in now exists twice. `server/app.ts` does it for Docker, and `functions/_lib/app.ts` does it here. The Functions import what does not depend on the platform, which is `server/google.ts`, but the routes, the cookies and the checks are written a second time, and the cookie encryption in `functions/_lib/sealer.ts` as well, because it uses WebCrypto instead of `node:crypto`.

So a change to the sign-in has to be made in both places. `tests/unit/cloudflare.test.ts` repeats the tests of the server for the Functions, and checks the content security policy of `_headers` against the one of the server, so that a difference shows up. It cannot know that you have forgotten to port a new feature.

The files that only Cloudflare reads are written by `npm run build:cloudflare` into `dist/` after the build, and are never in `public/`. So they cannot get into the container. The `Dockerfile` copies only `server/` and `dist/` into the image, and the test above checks that.
