# Curling: Schenkel

Tournament tool for the Schenkel system, 8–16 teams. Everyone can follow tournaments live; organisers log in with a shared password to create and edit them.

- `server.js`: Node HTTP server, JSON API and Postgres storage (`pg` is the only dependency)
- `public/schenkel.js`: ranking, pairing, validation and merging of simultaneous edits. Used by both server and browser
- `public/app.js`: user interface. Unsaved changes are kept in the browser until the server confirms them

## Run

    DATABASE_URL=postgres://... ADMIN_PASSWORD=test INSECURE_COOKIE=1 npm start
    TEST_DATABASE_URL=postgres://... npm test    # an empty database; without it the server test is skipped

## Deploy

Runs on Eyevinn OSC in the `ludde` workspace, described in `osc.toml`. The organiser password is in `.env` (not in git). Changing it logs everyone out.

    set -a; . ./.env; set +a; osc up

Deleted tournaments are only hidden (`deleted_at`) and can be restored in the database.

## Rules

From the Zuger Cherry Rocker 2010 regulations: points/ends/stones, and pairs that have already met are swapped from the top down.
https://www.cczug.ch/images/Cherries/Spielreglement_Cherry_Rocker_2010.pdf
How a bye is scored is our own choice and can be changed at setup.

Fonts: Sofia Sans Extra Condensed and Familjen Grotesk (SIL OFL), self-hosted Latin subsets.
