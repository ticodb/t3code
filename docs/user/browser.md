# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Save a login

On desktop or web, open **Settings → Browser → Logins** and choose **Add login** for the environment where you use the preview browser. Enter the website's address, including `https://` or `http://` and any custom port. You can paste a full sign-in URL. T3 Code saves the website's origin and drops the path and query.

Enter the username and password, and add a label if you want to distinguish accounts for the same site. Turn on **Also match subdomains** if you want the login to cover subdomains of that website.

Choose **Edit** to change a login. Leave the password field empty to keep the saved password. Choose **Delete** and confirm to remove the login and its password from the environment. On mobile, open **Settings → Environments** and select the environment to see its saved logins.

If your environment runs on a Mac with saved `t3fill` logins, choose **Import from t3fill** under **Settings → Browser → Logins**. Check the website address for each login you want to copy, then select those logins and import them. macOS may ask you to allow Keychain access on the host. Your existing `t3fill` logins stay in place and keep working.

## Fill a login

Open the website's sign-in page in the built-in browser and select the key beside the address bar. If several logins match, choose the account you want. T3 Code fills the fields and submits the form when it finds a sign-in button. If the page has no submit button, T3 Code leaves the fields filled.

Agent browser tools hide the filled password and block page scripts until the tab leaves the website's origin.

### Let an agent sign in

Ask your agent to sign in. If you have a saved login for the site, the agent can ask for approval in the thread. Check the website and account on the card. Choose an account if several match.

Choose **Fill and sign in** to approve once, **Allow for this thread** to let the agent use that login again for this site in the same thread, or **Don't fill** to decline. The agent never receives the password.

The thread shows when the agent fills a login. Choose **Stop allowing** on the approval row to revoke access. Access also ends when you archive or delete the thread, edit or delete the login, or restart the server.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

On a Mac with brwsrrr installed, choose **brwsrrr** under **Settings → Browser → Agents use**. Turn on **Let coding agents use brwsrrr** in brwsrrr and answer its prompt when an agent first uses the browser. You can also choose **Pair with brwsrrr** in T3 Code settings. Choose **Built-in** to switch back.

**Stop** in brwsrrr leaves the thread's tabs open. Send a new message in the thread to let the agent use them again. Archiving or settling the thread closes its brwsrrr tabs.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
