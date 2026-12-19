// batch9: Discord workflows — server/channel/member/role management + content pipelines
export default [
  // ---- channel creation & configuration ----
  {
    key: "discord9-create-voice-channel",
    weight: 100,
    definition: {
      name: "Create voice channel",
      description: "Create a voice channel and post confirmation to a log channel.",
      triggers: ["create a voice channel", "add a voice channel", "new voice channel called"],
      inputs: {
        name: { type: "string", required: true },
        confirm_channel_id: { type: "string" },
      },
      nodes: [
        { id: "create", tool: "discord_create_channel", args: { name: "{{input.name}}", type: "voice" } },
        {
          id: "confirm",
          tool: "discord_send_message",
          needs: ["create"],
          if: "create.ok && input.confirm_channel_id exists",
          args: { channel_id: "{{input.confirm_channel_id}}", content: "🔊 Voice channel created: **{{input.name}}**" },
        },
      ],
      output: { template: "Voice channel {{input.name}} created." },
    },
  },
  {
    key: "discord9-create-forum-channel",
    weight: 100,
    definition: {
      name: "Create forum channel",
      description: "Create a forum channel with a topic and announce it.",
      triggers: ["create a forum channel", "new forum for", "set up a forum"],
      inputs: {
        name: { type: "string", required: true },
        topic: { type: "string" },
        channel_id: { type: "string" },
      },
      nodes: [
        { id: "create", tool: "discord_create_channel", args: { name: "{{input.name}}", type: "forum", topic: "{{input.topic}}" } },
        {
          id: "announce",
          tool: "discord_send_message",
          needs: ["create"],
          if: "create.ok && input.channel_id exists",
          args: { channel_id: "{{input.channel_id}}", content: "💬 New forum channel: **{{input.name}}** — start a post!" },
        },
      ],
      output: { template: "Forum channel {{input.name}} created." },
    },
  },
  {
    key: "discord9-create-category-and-channels",
    weight: 100,
    definition: {
      name: "Create category + starter channels",
      description: "Create a category channel, then a text and voice channel under the same name.",
      triggers: ["create a category", "set up a new section", "new category with channels"],
      inputs: {
        name: { type: "string", required: true },
        topic: { type: "string" },
      },
      nodes: [
        { id: "category", tool: "discord_create_channel", args: { name: "{{input.name}}", type: "category" } },
        {
          id: "text",
          tool: "discord_create_channel",
          needs: ["category"],
          if: "category.ok",
          args: { name: "chat", type: "text", topic: "{{input.topic}}" },
        },
        {
          id: "voice",
          tool: "discord_create_channel",
          needs: ["category"],
          if: "category.ok",
          args: { name: "voice", type: "voice" },
        },
      ],
      output: { template: "Category {{input.name}} with chat + voice created." },
    },
  },
  {
    key: "discord9-rename-channel-announce",
    weight: 100,
    definition: {
      name: "Rename channel + announce",
      description: "Rename a channel and post the change to a log channel.",
      triggers: ["rename a channel", "channel rename announcement", "rename channel to"],
      inputs: {
        channel_id: { type: "string", required: true },
        name: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        { id: "rename", tool: "discord_edit_channel", args: { channel_id: "{{input.channel_id}}", name: "{{input.name}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["rename"],
          if: "rename.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "✏️ Channel renamed to **{{input.name}}**" },
        },
      ],
      output: { template: "Channel renamed to {{input.name}}." },
    },
  },
  {
    key: "discord9-channel-topic-sync",
    weight: 100,
    definition: {
      name: "Sync topic across channels",
      description: "Set the same topic on every channel ID in a JSON list.",
      triggers: ["update topics everywhere", "same topic on channels", "sync channel topics"],
      inputs: {
        channel_ids: { type: "json", required: true },
        topic: { type: "string", required: true },
      },
      nodes: [
        {
          id: "sync",
          tool: "discord_edit_channel",
          foreach: "{{input.channel_ids}}",
          args: { channel_id: "{{item}}", topic: "{{input.topic}}" },
          retry: { attempts: 2, backoff_ms: 1000 },
        },
      ],
      output: { template: "Topic synced to {{input.channel_ids}}." },
    },
  },
  {
    key: "discord9-channel-lockdown",
    weight: 100,
    definition: {
      name: "Channel lockdown",
      description: "Deny Send Messages on a channel for a role and post a notice.",
      triggers: ["lock down a channel", "mute a channel", "freeze channel posts"],
      inputs: {
        channel_id: { type: "string", required: true },
        role_id: { type: "string", required: true },
        deny: { type: "string", default: "2048" },
        notice: { type: "string" },
      },
      nodes: [
        {
          id: "lock",
          tool: "discord_set_channel_permission",
          args: { channel_id: "{{input.channel_id}}", target_id: "{{input.role_id}}", target_type: "role", allow: "0", deny: "{{input.deny}}" },
        },
        {
          id: "notice",
          tool: "discord_send_message",
          needs: ["lock"],
          if: "lock.ok && input.notice exists",
          args: { channel_id: "{{input.channel_id}}", content: "🔒 {{input.notice}}" },
        },
      ],
      output: { template: "Channel locked down." },
    },
  },
  {
    key: "discord9-channel-unlock",
    weight: 100,
    definition: {
      name: "Channel unlock",
      description: "Remove a channel permission overwrite and announce reopening.",
      triggers: ["unlock a channel", "reopen channel", "unmute a channel"],
      inputs: {
        channel_id: { type: "string", required: true },
        target_id: { type: "string", required: true },
        message: { type: "string" },
      },
      nodes: [
        { id: "unlock", tool: "discord_delete_channel_permission", args: { channel_id: "{{input.channel_id}}", target_id: "{{input.target_id}}" } },
        {
          id: "announce",
          tool: "discord_send_message",
          needs: ["unlock"],
          if: "unlock.ok && input.message exists",
          args: { channel_id: "{{input.channel_id}}", content: "🔓 {{input.message}}" },
        },
      ],
      output: { template: "Channel unlocked." },
    },
  },
  {
    key: "discord9-hide-channel-from-role",
    weight: 100,
    definition: {
      name: "Hide channel from role",
      description: "Deny View Channel for a role on a specific channel.",
      triggers: ["hide a channel", "private channel for role", "restrict channel access"],
      inputs: {
        channel_id: { type: "string", required: true },
        role_id: { type: "string", required: true },
        deny: { type: "string", default: "1024" },
      },
      nodes: [
        {
          id: "hide",
          tool: "discord_set_channel_permission",
          args: { channel_id: "{{input.channel_id}}", target_id: "{{input.role_id}}", target_type: "role", allow: "0", deny: "{{input.deny}}" },
        },
      ],
      output: { template: "Channel hidden from role." },
    },
  },
  {
    key: "discord9-archive-then-delete-channel",
    weight: 100,
    definition: {
      name: "Archive channel before delete",
      description: "Read recent messages, save an artifact, then delete the channel.",
      triggers: ["archive and delete channel", "delete channel after backup", "clean up old channel"],
      inputs: { channel_id: { type: "string", required: true }, limit: { type: "number", default: 100 } },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "save",
          tool: "artifact",
          needs: ["read"],
          if: "read.ok",
          args: { action: "write", name: "channel-archive.md", content: "# Archived channel\n\n{{read.output}}" },
        },
        {
          id: "delete",
          tool: "discord_delete_channel",
          needs: ["save"],
          if: "save.ok",
          args: { channel_id: "{{input.channel_id}}" },
        },
      ],
      output: { template: "Channel archived and deleted." },
    },
  },
  {
    key: "discord9-channel-permission-audit",
    weight: 100,
    definition: {
      name: "Channel permission audit",
      description: "Combine channels and roles into a permission audit artifact.",
      triggers: ["audit channel permissions", "permission audit", "review channel access"],
      inputs: {},
      nodes: [
        { id: "channels", tool: "discord_list_channels", args: {} },
        { id: "roles", tool: "discord_list_roles", args: {} },
        {
          id: "save",
          tool: "artifact",
          needs: ["channels", "roles"],
          if: "channels.ok || roles.ok",
          args: {
            action: "write",
            name: "channel-permission-audit.md",
            content: "# Channel permission audit\n\n## Channels\n{{channels.output}}\n\n## Roles\n{{roles.output}}",
          },
        },
      ],
      output: { template: "Permission audit saved." },
    },
  },

  // ---- roles ----
  {
    key: "discord9-create-tiered-roles",
    weight: 100,
    definition: {
      name: "Create tiered roles",
      description: "Create a set of tier roles in sequence and announce them.",
      triggers: ["create tier roles", "make support and mod roles", "set up server roles"],
      inputs: {
        prefix: { type: "string", default: "" },
        channel_id: { type: "string" },
      },
      nodes: [
        { id: "mod", tool: "discord_create_role", args: { name: "{{input.prefix}}Moderator" } },
        { id: "vip", tool: "discord_create_role", args: { name: "{{input.prefix}}VIP" } },
        { id: "bot", tool: "discord_create_role", args: { name: "{{input.prefix}}Bot" } },
        {
          id: "announce",
          tool: "discord_send_message",
          needs: ["mod", "vip", "bot"],
          if: "mod.ok && input.channel_id exists",
          args: { channel_id: "{{input.channel_id}}", content: "🏷️ New roles created: **{{input.prefix}}Moderator**, **{{input.prefix}}VIP**, **{{input.prefix}}Bot**" },
        },
      ],
      output: { template: "Tier roles created." },
    },
  },
  {
    key: "discord9-role-permission-change",
    weight: 100,
    definition: {
      name: "Change role permissions",
      description: "Update a role's permission bitfield and log the change.",
      triggers: ["change role permissions", "update role perms", "edit role permissions"],
      inputs: {
        role_id: { type: "string", required: true },
        permissions: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        { id: "edit", tool: "discord_edit_role_permissions", args: { role_id: "{{input.role_id}}", permissions: "{{input.permissions}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["edit"],
          if: "edit.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "🛡️ Role permissions updated: `{{input.role_id}}` → `{{input.permissions}}`" },
        },
      ],
      output: { template: "Role permissions updated." },
    },
  },
  {
    key: "discord9-role-rename-log",
    weight: 100,
    definition: {
      name: "Rename role + log",
      description: "Rename a role and post the change to a log channel.",
      triggers: ["rename a role", "rename role with log", "role rename"],
      inputs: {
        role_id: { type: "string", required: true },
        name: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        { id: "rename", tool: "discord_edit_role", args: { role_id: "{{input.role_id}}", name: "{{input.name}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["rename"],
          if: "rename.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "✏️ Role renamed to **{{input.name}}**" },
        },
      ],
      output: { template: "Role renamed." },
    },
  },
  {
    key: "discord9-delete-role-confirm",
    weight: 100,
    definition: {
      name: "Delete role + confirm",
      description: "Delete a role and post confirmation to a log channel.",
      triggers: ["delete a role", "remove a role", "get rid of role"],
      inputs: {
        role_id: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        { id: "delete", tool: "discord_delete_role", args: { role_id: "{{input.role_id}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["delete"],
          if: "delete.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "🗑️ Role deleted: `{{input.role_id}}`" },
        },
      ],
      output: { template: "Role deleted." },
    },
  },
  {
    key: "discord9-role-audit-report",
    weight: 100,
    definition: {
      name: "Role audit report",
      description: "List all roles and save a structured audit artifact.",
      triggers: ["audit roles", "role report", "review server roles"],
      inputs: {},
      nodes: [
        { id: "roles", tool: "discord_list_roles", args: {} },
        {
          id: "save",
          tool: "artifact",
          needs: ["roles"],
          if: "roles.ok",
          args: { action: "write", name: "role-audit.md", content: "# Role audit\n\n{{roles.output}}" },
        },
      ],
      output: { template: "Role audit saved." },
    },
  },

  // ---- members & moderation ----
  {
    key: "discord9-welcome-and-assign-role",
    weight: 100,
    definition: {
      name: "Welcome + auto role",
      description: "Post a welcome message and assign the Member role to a new user.",
      triggers: ["welcome new member", "onboard a member", "greet and assign role"],
      inputs: {
        channel_id: { type: "string", required: true },
        user_id: { type: "string", required: true },
        role_id: { type: "string", required: true },
      },
      nodes: [
        { id: "welcome", tool: "discord_send_message", args: { channel_id: "{{input.channel_id}}", content: "👋 Welcome <@{{input.user_id}}>! Check the rules, then introduce yourself." } },
        {
          id: "assign",
          tool: "discord_add_member_role",
          needs: ["welcome"],
          if: "welcome.ok",
          args: { user_id: "{{input.user_id}}", role_id: "{{input.role_id}}" },
        },
      ],
      output: { template: "Member welcomed and role assigned." },
    },
  },
  {
    key: "discord9-onboard-member-flow",
    weight: 100,
    definition: {
      name: "Member onboarding flow",
      description: "Welcome a member, add the Member role and remove the Unverified role.",
      triggers: ["onboard member", "verify a new member", "finish onboarding"],
      inputs: {
        channel_id: { type: "string", required: true },
        user_id: { type: "string", required: true },
        member_role_id: { type: "string", required: true },
        unverified_role_id: { type: "string" },
      },
      nodes: [
        { id: "welcome", tool: "discord_send_message", args: { channel_id: "{{input.channel_id}}", content: "🎉 <@{{input.user_id}}> has been verified — welcome aboard!" } },
        { id: "add", tool: "discord_add_member_role", needs: ["welcome"], args: { user_id: "{{input.user_id}}", role_id: "{{input.member_role_id}}" } },
        {
          id: "remove",
          tool: "discord_remove_member_role",
          needs: ["add"],
          if: "add.ok && input.unverified_role_id exists",
          args: { user_id: "{{input.user_id}}", role_id: "{{input.unverified_role_id}}" },
        },
      ],
      output: { template: "Member onboarded." },
    },
  },
  {
    key: "discord9-member-role-swap",
    weight: 100,
    definition: {
      name: "Member role swap",
      description: "Remove one role and add another for a member, then log it.",
      triggers: ["swap member roles", "change member role", "move member to role"],
      inputs: {
        user_id: { type: "string", required: true },
        remove_role_id: { type: "string" },
        add_role_id: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        {
          id: "remove",
          tool: "discord_remove_member_role",
          if: "input.remove_role_id exists",
          args: { user_id: "{{input.user_id}}", role_id: "{{input.remove_role_id}}" },
        },
        { id: "add", tool: "discord_add_member_role", needs: ["remove"], args: { user_id: "{{input.user_id}}", role_id: "{{input.add_role_id}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["add"],
          if: "add.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "🔁 Roles updated for <@{{input.user_id}}> → `{{input.add_role_id}}`" },
        },
      ],
      output: { template: "Member roles swapped." },
    },
  },
  {
    key: "discord9-kick-member-log",
    weight: 100,
    definition: {
      name: "Kick member + log",
      description: "Kick a member and record it in a moderation log channel.",
      triggers: ["kick a member", "remove member from server", "kick user"],
      inputs: {
        user_id: { type: "string", required: true },
        reason: { type: "string" },
        log_channel_id: { type: "string", required: true },
      },
      nodes: [
        { id: "kick", tool: "discord_kick_member", args: { user_id: "{{input.user_id}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["kick"],
          if: "kick.ok",
          args: { channel_id: "{{input.log_channel_id}}", content: "👢 Kicked <@{{input.user_id}}> — {{input.reason}}" },
        },
      ],
      output: { template: "Member kicked and logged." },
    },
  },
  {
    key: "discord9-ban-member-log",
    weight: 100,
    definition: {
      name: "Ban member + log",
      description: "Ban a member with a reason and purge recent messages, then log it.",
      triggers: ["ban a member", "ban user from server", "ban and delete messages"],
      inputs: {
        user_id: { type: "string", required: true },
        reason: { type: "string" },
        delete_message_seconds: { type: "number", default: 86400 },
        log_channel_id: { type: "string", required: true },
      },
      nodes: [
        {
          id: "ban",
          tool: "discord_ban_member",
          args: { user_id: "{{input.user_id}}", reason: "{{input.reason}}", delete_message_seconds: "{{input.delete_message_seconds}}" },
        },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["ban"],
          if: "ban.ok",
          args: { channel_id: "{{input.log_channel_id}}", content: "🔨 Banned <@{{input.user_id}}> — {{input.reason}}" },
        },
      ],
      output: { template: "Member banned and logged." },
    },
  },
  {
    key: "discord9-unban-member",
    weight: 100,
    definition: {
      name: "Unban member + log",
      description: "Lift a ban and post confirmation to a log channel.",
      triggers: ["unban a member", "lift a ban", "unban user"],
      inputs: {
        user_id: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        { id: "unban", tool: "discord_unban_member", args: { user_id: "{{input.user_id}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["unban"],
          if: "unban.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "✅ Unbanned <@{{input.user_id}}>" },
        },
      ],
      output: { template: "Member unbanned." },
    },
  },
  {
    key: "discord9-member-count-report",
    weight: 100,
    definition: {
      name: "Member count report",
      description: "Count up to 100 members and post the roster size to a channel.",
      triggers: ["how many members", "member count", "server size report"],
      inputs: {
        channel_id: { type: "string", required: true },
        limit: { type: "number", default: 100 },
      },
      nodes: [
        { id: "members", tool: "discord_list_members", args: { limit: "{{input.limit}}" } },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["members"],
          if: "members.ok",
          args: { channel_id: "{{input.channel_id}}", content: "👥 Member roster (up to {{input.limit}}):\n{{members.output}}" },
        },
      ],
      output: { template: "Member report posted." },
    },
  },

  // ---- content pipelines ----
  {
    key: "discord9-channel-digest-to-channel",
    weight: 100,
    definition: {
      name: "Channel digest cross-post",
      description: "Read a channel's recent messages, trim to fit, and post the digest elsewhere.",
      triggers: ["digest a channel", "summarize channel to", "catch up digest"],
      inputs: {
        source_channel_id: { type: "string", required: true },
        target_channel_id: { type: "string", required: true },
        limit: { type: "number", default: 50 },
      },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.source_channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "trim",
          tool: "sandbox_exec",
          needs: ["read"],
          if: "read.ok",
          args: {
            command: "cat <<'RELINK_EOF' | head -c 1800\n{{read.output}}\nRELINK_EOF",
            timeout_seconds: 10,
          },
        },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["trim"],
          if: "trim.ok",
          args: { channel_id: "{{input.target_channel_id}}", content: "📋 Digest of <#{{input.source_channel_id}}>:\n{{trim.output}}" },
        },
      ],
      output: { template: "Digest posted to the target channel." },
    },
  },
  {
    key: "discord9-announcement-crosspost",
    weight: 100,
    definition: {
      name: "Announcement cross-post",
      description: "Send one announcement message to every channel in a JSON list.",
      triggers: ["announce to all channels", "cross post announcement", "broadcast to channels"],
      inputs: {
        channel_ids: { type: "json", required: true },
        message: { type: "string", required: true },
      },
      nodes: [
        {
          id: "post_each",
          tool: "discord_send_message",
          foreach: "{{input.channel_ids}}",
          args: { channel_id: "{{item}}", content: "📢 {{input.message}}" },
          retry: { attempts: 2, backoff_ms: 1000 },
        },
      ],
      output: { template: "Announcement broadcast to all channels." },
    },
  },
  {
    key: "discord9-weekly-recap",
    weight: 100,
    definition: {
      name: "Weekly recap post",
      description: "Read a channel's week of messages, save a recap artifact and post highlights.",
      triggers: ["weekly recap", "recap this channel", "week in review"],
      inputs: {
        channel_id: { type: "string", required: true },
        limit: { type: "number", default: 100 },
      },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "save",
          tool: "artifact",
          needs: ["read"],
          if: "read.ok",
          args: { action: "write", name: "weekly-recap.md", content: "# Weekly recap\n\n{{read.output}}" },
        },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["save"],
          if: "save.ok",
          args: { channel_id: "{{input.channel_id}}", content: "🗓️ Weekly recap saved — highlights from the last {{input.limit}} messages are in the artifact." },
        },
      ],
      output: { template: "Weekly recap saved and announced." },
    },
  },
  {
    key: "discord9-event-info-post",
    weight: 100,
    definition: {
      name: "Event info → Discord",
      description: "Research an event on the web and post the details to a channel.",
      triggers: ["post event info", "share event details", "announce an event"],
      inputs: {
        event: { type: "string", required: true },
        channel_id: { type: "string", required: true },
      },
      nodes: [
        { id: "research", tool: "sandbox_research", args: { objective: "Find date, time, venue and ticket info for: {{input.event}}" } },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["research"],
          if: "research.ok",
          args: { channel_id: "{{input.channel_id}}", content: "🎪 **{{input.event}}**\n\n{{research.output}}" },
        },
      ],
      output: { template: "Event info posted." },
    },
  },
  {
    key: "discord9-news-digest-post",
    weight: 100,
    definition: {
      name: "News digest → Discord",
      description: "Search the web for news on a topic and post a digest to a channel.",
      triggers: ["post news digest", "share latest news", "news for channel"],
      inputs: {
        topic: { type: "string", required: true },
        channel_id: { type: "string", required: true },
      },
      nodes: [
        { id: "search", tool: "sandbox_web_search", args: { query: "latest news {{input.topic}}" } },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["search"],
          if: "search.ok",
          args: { channel_id: "{{input.channel_id}}", content: "📰 News on **{{input.topic}}**:\n\n{{search.output}}" },
        },
      ],
      output: { template: "News digest posted." },
    },
  },
  {
    key: "discord9-poll-post",
    weight: 100,
    definition: {
      name: "Post a poll",
      description: "Post a formatted poll question with numbered options to a channel.",
      triggers: ["post a poll", "create a poll", "ask the server"],
      inputs: {
        channel_id: { type: "string", required: true },
        question: { type: "string", required: true },
        options: { type: "string", default: "1️⃣ Yes\n2️⃣ No\n3️⃣ Maybe" },
      },
      nodes: [
        {
          id: "post",
          tool: "discord_send_message",
          args: { channel_id: "{{input.channel_id}}", content: "📊 **{{input.question}}**\n\n{{input.options}}\n\nReact to vote!" },
        },
      ],
      output: { template: "Poll posted." },
    },
  },
  {
    key: "discord9-meeting-notes-post",
    weight: 100,
    definition: {
      name: "Post meeting notes",
      description: "Post formatted meeting notes to a channel.",
      triggers: ["post meeting notes", "share meeting summary", "drop notes in channel"],
      inputs: {
        channel_id: { type: "string", required: true },
        title: { type: "string", required: true },
        notes: { type: "string", required: true },
      },
      nodes: [
        {
          id: "post",
          tool: "discord_send_message",
          args: { channel_id: "{{input.channel_id}}", content: "📝 **{{input.title}}**\n\n{{input.notes}}" },
        },
      ],
      output: { template: "Meeting notes posted." },
    },
  },
  {
    key: "discord9-maintenance-notice",
    weight: 100,
    definition: {
      name: "Maintenance notice",
      description: "Set a channel topic to a maintenance note and post a warning.",
      triggers: ["maintenance notice", "server maintenance", "downtime warning"],
      inputs: {
        channel_id: { type: "string", required: true },
        message: { type: "string", required: true },
        topic: { type: "string", default: "Under maintenance" },
      },
      nodes: [
        { id: "topic", tool: "discord_edit_channel", args: { channel_id: "{{input.channel_id}}", topic: "{{input.topic}}" } },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["topic"],
          if: "topic.ok",
          args: { channel_id: "{{input.channel_id}}", content: "🛠️ {{input.message}}" },
        },
      ],
      output: { template: "Maintenance notice posted." },
    },
  },
  {
    key: "discord9-event-schedule-post",
    weight: 100,
    definition: {
      name: "Post event schedule",
      description: "Post a formatted schedule for an upcoming event to a channel.",
      triggers: ["post event schedule", "share schedule", "event lineup post"],
      inputs: {
        channel_id: { type: "string", required: true },
        event: { type: "string", required: true },
        schedule: { type: "string", required: true },
      },
      nodes: [
        {
          id: "post",
          tool: "discord_send_message",
          args: { channel_id: "{{input.channel_id}}", content: "🗓️ **{{input.event}}** — schedule:\n\n{{input.schedule}}" },
        },
      ],
      output: { template: "Schedule posted." },
    },
  },
  {
    key: "discord9-role-mention-announce",
    weight: 100,
    definition: {
      name: "Role mention announcement",
      description: "Ping a role with an announcement message in a channel.",
      triggers: ["announce to a role", "ping the team", "role announcement"],
      inputs: {
        channel_id: { type: "string", required: true },
        role_id: { type: "string", required: true },
        message: { type: "string", required: true },
      },
      nodes: [
        {
          id: "post",
          tool: "discord_send_message",
          args: { channel_id: "{{input.channel_id}}", content: "<@&{{input.role_id}}> {{input.message}}" },
        },
      ],
      output: { template: "Role announcement posted." },
    },
  },
  {
    key: "discord9-changelog-post",
    weight: 100,
    definition: {
      name: "Post changelog",
      description: "Post a formatted changelog entry to a channel.",
      triggers: ["post changelog", "share update notes", "changelog for server"],
      inputs: {
        channel_id: { type: "string", required: true },
        version: { type: "string", required: true },
        changes: { type: "string", required: true },
      },
      nodes: [
        {
          id: "post",
          tool: "discord_send_message",
          args: { channel_id: "{{input.channel_id}}", content: "🚀 **Changelog {{input.version}}**\n\n{{input.changes}}" },
        },
      ],
      output: { template: "Changelog posted." },
    },
  },


  // ---- audits, reports & webhooks ----
  {
    key: "discord9-server-health-check",
    weight: 100,
    definition: {
      name: "Server health check",
      description: "Pull guild, channels, roles and members in parallel into one report.",
      triggers: ["server health check", "full server report", "server status report"],
      inputs: { limit: { type: "number", default: 50 } },
      nodes: [
        { id: "guild", tool: "discord_get_guild", args: {} },
        { id: "channels", tool: "discord_list_channels", args: {} },
        { id: "roles", tool: "discord_list_roles", args: {} },
        { id: "members", tool: "discord_list_members", args: { limit: "{{input.limit}}" } },
        {
          id: "save",
          tool: "artifact",
          needs: ["guild", "channels", "roles", "members"],
          if: "guild.ok || channels.ok || roles.ok || members.ok",
          args: {
            action: "write",
            name: "server-health.md",
            content: "# Server health check\n\n## Server\n{{guild.output}}\n\n## Channels\n{{channels.output}}\n\n## Roles\n{{roles.output}}\n\n## Members\n{{members.output}}",
          },
        },
      ],
      output: { template: "Health check saved." },
    },
  },
  {
    key: "discord9-channel-backup",
    weight: 100,
    definition: {
      name: "Channel inventory backup",
      description: "List all channels and save a timestamped backup artifact.",
      triggers: ["backup channels", "channel backup", "export channel list"],
      inputs: {},
      nodes: [
        { id: "channels", tool: "discord_list_channels", args: {} },
        {
          id: "save",
          tool: "artifact",
          needs: ["channels"],
          if: "channels.ok",
          args: { action: "write", name: "channel-backup.md", content: "# Channel backup\n\n{{channels.output}}" },
        },
      ],
      output: { template: "Channel backup saved." },
    },
  },
  {
    key: "discord9-member-role-crossref",
    weight: 100,
    definition: {
      name: "Member × role cross-reference",
      description: "Combine members and roles into a cross-reference artifact.",
      triggers: ["member role report", "who has which roles", "role membership audit"],
      inputs: { limit: { type: "number", default: 100 } },
      nodes: [
        { id: "members", tool: "discord_list_members", args: { limit: "{{input.limit}}" } },
        { id: "roles", tool: "discord_list_roles", args: {} },
        {
          id: "save",
          tool: "artifact",
          needs: ["members", "roles"],
          if: "members.ok || roles.ok",
          args: {
            action: "write",
            name: "member-role-crossref.md",
            content: "# Member × role cross-reference\n\n## Members\n{{members.output}}\n\n## Roles\n{{roles.output}}",
          },
        },
      ],
      output: { template: "Cross-reference saved." },
    },
  },
  {
    key: "discord9-message-review-archive",
    weight: 100,
    definition: {
      name: "Message review archive",
      description: "Read a channel for review and save a moderation-review artifact.",
      triggers: ["review channel messages", "message review", "audit recent messages"],
      inputs: { channel_id: { type: "string", required: true }, limit: { type: "number", default: 100 } },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "save",
          tool: "artifact",
          needs: ["read"],
          if: "read.ok",
          args: { action: "write", name: "message-review.md", content: "# Message review\n\n{{read.output}}" },
        },
      ],
      output: { template: "Review archive saved." },
    },
  },
  {
    key: "discord9-webhook-relay",
    weight: 100,
    definition: {
      name: "Discord → webhook relay",
      description: "Read a Discord channel and forward the content to an HTTP webhook.",
      triggers: ["relay to webhook", "forward messages to webhook", "discord to webhook"],
      inputs: {
        channel_id: { type: "string", required: true },
        webhook_url: { type: "string", required: true },
        limit: { type: "number", default: 20 },
      },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "relay",
          tool: "http_request",
          needs: ["read"],
          if: "read.ok",
          args: {
            url: "{{input.webhook_url}}",
            method: "POST",
            headers: { "Content-Type": "text/plain; charset=utf-8" },
            body: "Discord digest from <#{{input.channel_id}}>:\n{{read.output}}",
          },
        },
      ],
      output: { template: "Messages relayed to webhook." },
    },
  },
  {
    key: "discord9-quote-to-channel",
    weight: 100,
    definition: {
      name: "Quote messages to channel",
      description: "Read messages from one channel and repost a trimmed copy to another.",
      triggers: ["quote messages to", "mirror messages", "copy messages to channel"],
      inputs: {
        source_channel_id: { type: "string", required: true },
        target_channel_id: { type: "string", required: true },
        limit: { type: "number", default: 20 },
      },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.source_channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "trim",
          tool: "sandbox_exec",
          needs: ["read"],
          if: "read.ok",
          args: {
            command: "cat <<'RELINK_EOF' | head -c 1800\n{{read.output}}\nRELINK_EOF",
            timeout_seconds: 10,
          },
        },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["trim"],
          if: "trim.ok",
          args: { channel_id: "{{input.target_channel_id}}", content: "💬 From <#{{input.source_channel_id}}>:\n{{trim.output}}" },
        },
      ],
      output: { template: "Messages reposted." },
    },
  },
  {
    key: "discord9-scheduled-post-reminder",
    weight: 100,
    definition: {
      name: "Scheduled post reminder",
      description: "Post a reminder about an upcoming scheduled post or event.",
      triggers: ["remind about event", "scheduled post reminder", "upcoming reminder"],
      inputs: {
        channel_id: { type: "string", required: true },
        when: { type: "string", required: true },
        what: { type: "string", required: true },
      },
      nodes: [
        {
          id: "post",
          tool: "discord_send_message",
          args: { channel_id: "{{input.channel_id}}", content: "⏰ Reminder — **{{input.what}}** is coming up {{input.when}}!" },
        },
      ],
      output: { template: "Reminder posted." },
    },
  },
  {
    key: "discord9-permission-diff-verify",
    weight: 100,
    definition: {
      name: "Permission change + verify",
      description: "Apply a channel permission overwrite then re-list channels to verify.",
      triggers: ["change permissions and verify", "set overwrite then check", "permission change audit"],
      inputs: {
        channel_id: { type: "string", required: true },
        target_id: { type: "string", required: true },
        target_type: { type: "string", default: "role" },
        allow: { type: "string", default: "0" },
        deny: { type: "string", required: true },
      },
      nodes: [
        {
          id: "set",
          tool: "discord_set_channel_permission",
          args: { channel_id: "{{input.channel_id}}", target_id: "{{input.target_id}}", target_type: "{{input.target_type}}", allow: "{{input.allow}}", deny: "{{input.deny}}" },
        },
        { id: "verify", tool: "discord_list_channels", needs: ["set"], if: "set.ok", args: {} },
        {
          id: "save",
          tool: "artifact",
          needs: ["verify"],
          if: "verify.ok",
          args: { action: "write", name: "permission-verify.md", content: "# Permission change verification\n\nTarget: {{input.target_id}} on {{input.channel_id}}\n\n{{verify.output}}" },
        },
      ],
      output: { template: "Permissions updated and verified." },
    },
  },
  {
    key: "discord9-stale-channel-cleanup",
    weight: 100,
    definition: {
      name: "Stale channel cleanup",
      description: "Read a channel's recent activity, archive it, then delete it if empty-looking.",
      triggers: ["clean up stale channel", "delete inactive channel", "purge old channel"],
      inputs: { channel_id: { type: "string", required: true }, limit: { type: "number", default: 50 } },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "save",
          tool: "artifact",
          needs: ["read"],
          if: "read.ok",
          args: { action: "write", name: "stale-channel-archive.md", content: "# Stale channel archive\n\n{{read.output}}" },
        },
        {
          id: "delete",
          tool: "discord_delete_channel",
          needs: ["save"],
          if: "save.ok",
          args: { channel_id: "{{input.channel_id}}" },
        },
      ],
      output: { template: "Stale channel archived and removed." },
    },
  },
  {
    key: "discord9-welcome-setup-pack",
    weight: 100,
    definition: {
      name: "Welcome setup pack",
      description: "Create a Member role, post rules, and point newcomers at introductions.",
      triggers: ["set up welcome flow", "welcome pack setup", "new member setup"],
      inputs: {
        channel_id: { type: "string", required: true },
        rules: { type: "string", default: "Be kind. No spam. Read the rules before posting." },
      },
      nodes: [
        { id: "role", tool: "discord_create_role", args: { name: "Member" } },
        {
          id: "rules",
          tool: "discord_send_message",
          needs: ["role"],
          if: "role.ok",
          args: { channel_id: "{{input.channel_id}}", content: "📜 Welcome! Server rules:\n{{input.rules}}\n\nIntroduce yourself in the introductions channel." },
        },
      ],
      output: { template: "Welcome setup complete." },
    },
  },
  {
    key: "discord9-readonly-channel-setup",
    weight: 100,
    definition: {
      name: "Read-only channel setup",
      description: "Create a channel and deny Send Messages for a role to make it read-only.",
      triggers: ["make a read only channel", "announcement only channel", "create read-only channel"],
      inputs: {
        name: { type: "string", required: true },
        role_id: { type: "string", required: true },
        topic: { type: "string" },
      },
      nodes: [
        { id: "create", tool: "discord_create_channel", args: { name: "{{input.name}}", type: "text", topic: "{{input.topic}}" } },
        {
          id: "lock",
          tool: "discord_set_channel_permission",
          needs: ["create"],
          if: "create.ok",
          args: { channel_id: "{{create.output}}", target_id: "{{input.role_id}}", target_type: "role", allow: "0", deny: "2048" },
        },
      ],
      output: { template: "Read-only channel {{input.name}} created." },
    },
  },
  {
    key: "discord9-activity-report-post",
    weight: 100,
    definition: {
      name: "Activity report → channel",
      description: "Gather members, channels and roles, then post a summary to a channel.",
      triggers: ["post activity report", "server activity summary", "activity report to channel"],
      inputs: {
        channel_id: { type: "string", required: true },
        limit: { type: "number", default: 50 },
      },
      nodes: [
        { id: "members", tool: "discord_list_members", args: { limit: "{{input.limit}}" } },
        { id: "channels", tool: "discord_list_channels", args: {} },
        { id: "roles", tool: "discord_list_roles", args: {} },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["members", "channels", "roles"],
          if: "members.ok || channels.ok || roles.ok",
          args: {
            channel_id: "{{input.channel_id}}",
            content: "📊 **Server activity report**\n\n**Members**\n{{members.output}}\n\n**Channels**\n{{channels.output}}\n\n**Roles**\n{{roles.output}}",
          },
        },
      ],
      output: { template: "Activity report posted." },
    },
  },





  {
    key: "discord9-topic-weather-post",
    weight: 100,
    definition: {
      name: "Topic brief → Discord",
      description: "Research a topic and post a short brief to a channel.",
      triggers: ["post a brief on", "share research on", "topic brief to channel"],
      inputs: {
        topic: { type: "string", required: true },
        channel_id: { type: "string", required: true },
      },
      nodes: [
        { id: "research", tool: "sandbox_research", args: { objective: "Write a concise brief on: {{input.topic}}" } },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["research"],
          if: "research.ok",
          args: { channel_id: "{{input.channel_id}}", content: "📚 **{{input.topic}}**\n\n{{research.output}}" },
        },
      ],
      output: { template: "Brief posted." },
    },
  },
  {
    key: "discord9-mirror-announcements",
    weight: 100,
      definition: {
      name: "Mirror announcements",
      description: "Read an announcements channel and repost its latest content to another channel.",
      triggers: ["mirror announcements", "copy announcements to", "sync announcement channels"],
      inputs: {
        source_channel_id: { type: "string", required: true },
        target_channel_id: { type: "string", required: true },
        limit: { type: "number", default: 10 },
      },
      nodes: [
        { id: "read", tool: "discord_read_messages", args: { channel_id: "{{input.source_channel_id}}", limit: "{{input.limit}}" } },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["read"],
          if: "read.ok",
          args: { channel_id: "{{input.target_channel_id}}", content: "📣 Mirrored from <#{{input.source_channel_id}}>:\n{{read.output}}" },
        },
      ],
      output: { template: "Announcements mirrored." },
    },
  },
  {
    key: "discord9-channel-topic-from-input",
    weight: 100,
    definition: {
      name: "Set channel topic + confirm",
      description: "Update a channel topic and confirm in a log channel.",
      triggers: ["set channel topic", "update channel description", "topic update confirmation"],
      inputs: {
        channel_id: { type: "string", required: true },
        topic: { type: "string", required: true },
        log_channel_id: { type: "string" },
      },
      nodes: [
        { id: "edit", tool: "discord_edit_channel", args: { channel_id: "{{input.channel_id}}", topic: "{{input.topic}}" } },
        {
          id: "log",
          tool: "discord_send_message",
          needs: ["edit"],
          if: "edit.ok && input.log_channel_id exists",
          args: { channel_id: "{{input.log_channel_id}}", content: "📝 Topic updated on <#{{input.channel_id}}>: {{input.topic}}" },
        },
      ],
      output: { template: "Topic updated." },
    },
  },
  {
    key: "discord9-member-activity-report",
    weight: 100,
    definition: {
      name: "Member activity report",
      description: "List members and save a member activity artifact.",
      triggers: ["member activity report", "who is active", "member report"],
      inputs: { limit: { type: "number", default: 100 } },
      nodes: [
        { id: "members", tool: "discord_list_members", args: { limit: "{{input.limit}}" } },
        {
          id: "save",
          tool: "artifact",
          needs: ["members"],
          if: "members.ok",
          args: { action: "write", name: "member-activity.md", content: "# Member activity\n\n{{members.output}}" },
        },
      ],
      output: { template: "Member report saved." },
    },
  },
  {
    key: "discord9-guild-info-post",
    weight: 100,
    definition: {
      name: "Server info post",
      description: "Fetch guild info and post a server summary to a channel.",
      triggers: ["post server info", "share server details", "server info to channel"],
      inputs: { channel_id: { type: "string", required: true } },
      nodes: [
        { id: "guild", tool: "discord_get_guild", args: {} },
        {
          id: "post",
          tool: "discord_send_message",
          needs: ["guild"],
          if: "guild.ok",
          args: { channel_id: "{{input.channel_id}}", content: "🏰 **Server info**\n\n{{guild.output}}" },
        },
      ],
      output: { template: "Server info posted." },
    },
  },

];
