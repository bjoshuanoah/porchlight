![Porchlight](docs/images/porchlight-banner.png)

**A shared front porch. A personal AI agent for each family member.**

Porchlight is an open-source, self-hosted family hub. One installation gives your household a shared timeline and each member the option to enable their own local-first agent.

## Install

```bash
npm install -g porchlight
```

Full installation instructions (system requirements, installing from a signed GitHub release tarball, running from your checkout, first run, and updates) live in [`docs/installation.md`](docs/installation.md).

## Family Hub

**The front porch.** Share photos, videos, and everyday updates with your family. Follow what everyone's been up to in a chronological timeline, or share something with a specific group.

![Illustrative Family Hub view showing a post about dinner on the porch](docs/images/family-hub.png)

## Lux

<img src="docs/images/lux-avatar.png" alt="Lux's amber silicon flame avatar" width="88">

**One installation, a dedicated agent for each member.** Give your agent a name and personality of its own. It has its own conversations, memory, workspace, and jobs, and works within your permissions. It can read the family posts you can see and draft a post for you to publish.

Ask Lux to make a PDF, organize project files, or remind you to water the herbs every Saturday.

![Illustrative Lux view showing project files and a weekly herb-watering reminder](docs/images/lux-workspace.png)

### Memory across conversations

Lux uses **tri-state memory** to keep important information available, carry topic summaries across conversations in a project, and find older context through search. Start a fresh chat in a project and ask where you left off. Lux can use the topic summaries from the rest of that project to answer.

### What Lux can do

| Capability | What Lux can do |
| --- | --- |
| Workspace | List, read, write, delete, parse, and deliver files from its workspace. |
| Search | Find web results with titles, links, and snippets. |
| Fetch | Make HTTP requests with a specified method, URL, headers, and body. |
| Reader | Load JavaScript-heavy pages and extract readable text. |
| PDF | Create formatted PDF documents in the workspace. |
| Images | Generate images locally and save the results to the workspace. |
| Social | Read the posts you can see and draft updates for you to publish. |
| Jobs | Run reminders and recurring tasks on schedules you manage. |
| Code | Run scripts and install packages in its own isolated Python environment, with limits and an audit trail. |

Web features connect to external sites when used.

## Porchlight Home

**Alpha · Coming soon.** Smart home and security in Porchlight, including device control, camera activity, and useful alerts.

## License

[MIT](LICENSE)
