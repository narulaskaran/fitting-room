# Set up with a coding agent

A coding agent that can run commands on your computer can start Fitting Room and help you fill in your clothing list. You can also do all of it yourself; the [README](../README.md) shows how.

Give your agent this:

> Read `skills/fitting-room-setup/SKILL.md` in the Fitting Room repository and help me set it up.

If your agent loads skills from a folder, copy `skills/fitting-room-setup` there. Keep the repository too, since the skill links to its guides.

## What to expect

1. **Start or find the studio.** It runs in Docker on your computer. Your records stay in a Docker volume or a folder you choose.
2. **Turn on agent access.** The agent asks first. There is no password, so leave it off if people or devices you don't trust can reach the studio.
3. **Add your clothes.** Say what you want, own or like. If you already used the studio, you [review those records](agents.md#bring-in-older-records) and approve what moves to the list.
4. **Check it.** Open **Considering → My list** in the studio.

Measurements are entered by you under **My fit**. Agents can't read or set them, and there is no photo-based fitting yet.

Whatever your agent reads is sent to its model provider. It should ask before reading your records or photos.
