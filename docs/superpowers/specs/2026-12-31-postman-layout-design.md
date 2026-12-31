# Postman-style layout

## Intent
The owner asked to fix the UI for web and desktop, and chose a Postman-style layout. The app should feel familiar to
someone who uses Postman, with every current feature still reachable. It copies the arrangement, not Postman's brand.

Faults in today's main screen that the change must remove:
1. The sidebar scrolls sideways (Account and Local agent stick out).
2. Six loose sidebar buttons of different widths push collections and History down.
3. The area below a request is blank until it is sent.
4. Every button has the same weight.

## Layout

```
+------+------------------+----------------------------------------------------+
| rail | side column      | top bar: [Search Ctrl+K]  [environment v] [Variables] [Globals]  [account] |
|      |                  +----------------------------------------------------+
| Coll | Collections      | tabs                                               |
| Hist | [New] [Import]   | name                                        [Save] |
| Live | tree             | [method] [URL.......................] [Send] [Code] |
|      |                  | Params Auth Headers Body ...                       |
| Team |                  +-------------------- drag ---------------------------+
|      |                  | Response                                           |
| Gear |                  |                                                    |
+------+------------------+----------------------------------------------------+
| Console                                                            run bar   |
+------------------------------------------------------------------------------+
```

- **Rail** (icon with a text label): Collections, History, Live (WebSocket / SSE), Teams, and Settings at the bottom.
  Collections and History change the side column. Live, Teams and Settings open in the working area.
- **Side column:** the collection tree with New, Import file and Import folder above it; or the history list.
- **Top bar:** search and commands, environment picker with its buttons, account at the right end.
- **Settings:** proxy and certificates, theme, local agent (web) or agent panel (desktop), keyboard shortcuts.
- **Request and response:** request above, response below, with a divider that drags and also moves with the arrow
  keys. Its position is remembered. Before the first send the response pane says "Send a request to see the response
  here."
- **Buttons:** only Send uses the accent fill. Save and Code are outlined. Small actions are text buttons.
- **Runner, mock server, git** keep opening in the working area, as now.
- **Narrow windows (640px and less):** the rail becomes a row along the top, and the side column folds away.

## Goals
- Every feature reachable today stays reachable, on web and desktop alike (one shared code).
- Light and dark themes, visible keyboard focus, no sideways scrolling.

## Non-goals
- No new colors or fonts, and no new dependencies (icons are small inline SVGs of our own).
- No workspace picker: workspaces hold no collections yet, so a picker would change nothing. It arrives with
  collection sync.
- No change to how requests, scripts, files or the server work.
- The side column does not resize.

## Approaches
1. **Tidy the current layout:** smallest change, but does not give the Postman arrangement. Not chosen.
2. **Postman-style layout:** rail, top bar, response pane. Larger change to the app shell and styles. **Chosen by
   the owner.**
3. **Adopt a component library:** faster panels, but a new dependency and a restyle of every screen. Not chosen.

## Order of work
1. Shell: rail, side column, top bar, Settings screen.
2. Request and response panes, empty state, button weights.
3. Other screens (Teams, People, Runner, Mock, Git, dialogs), dark theme, narrow windows.

Checked on the web build in a browser and on a desktop build under the smoke-test identifier.
