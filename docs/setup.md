# Set up with a coding agent

A coding agent that can run commands on your computer can start Fitting Room and help you fill in your clothing list. You can also do all of it yourself; the [README](../README.md) shows how.

Give your agent this:

> Read `skills/fitting-room-setup/SKILL.md` in the Fitting Room repository and help me set it up.

If your agent loads skills from a folder, copy `skills/fitting-room-setup` there. The skill's links point into this repository, so keep your checkout and tell the agent where it is.

An agent without a terminal on that computer can still help: it tells you which commands to run, or talks you through the studio.

## What to expect

1. **Find or start the studio.** The agent asks whether you already have one and looks for it before starting anything, so you don't end up with two.
2. **Bring in what you have.** If you used the studio before, open it once in each browser you used, then [review those records](agents.md#bring-in-older-records). This comes before anything else is added.
3. **Agent access, if you want it.** The agent asks first. There is no password, so leave it off if people or devices you don't trust can reach the studio. You can keep the list yourself instead.
4. **Add your clothes.** Say what you want, own or like.
5. **Check it.** Open **Considering → My list** in the studio.

Agents can note a piece's options and a size hint. Your measurements and fit history are yours to enter under **My fit**.

If you [move sizing into the studio](agents.md#move-sizing-into-the-studio), your agent can also help with [guided setup](agents.md#guided-setup): you tell it your measurements, and you compare and approve the model's new shape in the studio. You can also [fit the model from a photo](agents.md#fit-from-a-photo) by marking points on it; the photo stays in your browser. This shapes the mannequin approximately and does not reconstruct your body or face. **Fit check** can judge a garment from photos of you wearing it.

Whatever your agent reads is sent to its model provider. It should ask before reading your records or photos.
