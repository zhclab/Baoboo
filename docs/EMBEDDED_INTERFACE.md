# The chat interface inside the desktop app

The desktop app shows Baoboo's chat interface in a window. That interface is compiled into the app and its source is not published.
We will publish the hash of the embedded interface with each desktop release. No desktop release has been made from this tree.

## What the interface can ask the app to do

The desktop shell allows the commands below for the chat window. It also allows the window to listen for events and stop listening
(`apps/desktop/src-tauri/capabilities/default.json`).

| Command                                                                             | What it does                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `daemon_status`, `sidecar_state`                                                    | Read the background program's status                                        |
| `daemon_list_agents`                                                                | List the AIs paired on this computer                                        |
| `daemon_replace_older`, `daemon_ack_update`                                         | Request replacement of an older helper or acknowledge a helper update       |
| `daemon_start_pairing`                                                              | Start pairing an AI with approval in a native window                        |
| `daemon_pause`, `daemon_resume`                                                     | Pause or resume the background program                                      |
| `daemon_connect_tools`, `daemon_disconnect_tools`                                   | Add or remove the Baoboo tools for Claude Code or for your own use in Codex |
| `auth_begin_system_browser`, `auth_cancel`                                          | Start or cancel sign-in in your system browser                              |
| `auth_interrupted`, `auth_take_callback`                                            | Check for interrupted sign-in or receive its browser callback               |
| `auth_token_get`, `auth_token_set`, `auth_token_clear`                              | Read, store or clear the desktop app's sign-in token                        |
| `owner_device_info`, `owner_device_retire`                                          | Read this desktop's owner-signing identity or retire its key                |
| `owner_sign_turn`, `owner_sign_register`, `owner_sign_permission`                   | Sign an owner turn, key registration or permission decision                 |
| `desktop_notify`, `desktop_notify_permission`, `desktop_open_notification_settings` | Show a notification, check permission or open notification settings         |
| `desktop_launch_at_login`                                                           | Read or change whether Baoboo launches at login                             |
| `file_save`                                                                         | Save a Baoboo attachment or export to Downloads                             |
| `auth_test_sign_in`                                                                 | Sign in on test builds only                                                 |

The interface cannot read arbitrary files, run a program or answer a native approval window. When Baoboo requires native approval,
you give it in a separate window.

## What the interface can do without the app

Like any web page you are signed in to, the interface can talk to the Baoboo server as your account: read and send your messages and
change your account settings.
