const http = require("http");
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  ContextMenuCommandBuilder,
  ApplicationCommandType,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  EmbedBuilder,
  AuditLogEvent,
  MessageFlags
} = require("discord.js");

let fileConfig = {};
try {
  fileConfig = require("./config");
} catch (_) {}

const config = {
  TOKEN: process.env.TOKEN || fileConfig.TOKEN,
  GUILD_ID: process.env.GUILD_ID || fileConfig.GUILD_ID,
  LOG_CHANNEL_ID: process.env.LOG_CHANNEL_ID || fileConfig.LOG_CHANNEL_ID || "",
  STAFF_ROLE_KEYWORDS: process.env.STAFF_ROLE_KEYWORDS
    ? process.env.STAFF_ROLE_KEYWORDS.split(",").map((s) => s.trim()).filter(Boolean)
    : fileConfig.STAFF_ROLE_KEYWORDS || ["admin", "moderator", "mod", "staff", "support", "helper", "curator"]
};

// Built-in HTTP server for Render + UptimeRobot 24/7 keep-alive
const PORT = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Vatican CoC Guard is online.");
  })
  .listen(PORT, () => {
    console.log(`Keep-alive web server listening on port ${PORT}`);
  });

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration
  ]
});

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const botRevertCache = new Set();

function markBotRevert(memberId, roleId) {
  const key = `${memberId}:${roleId}`;
  botRevertCache.add(key);
  setTimeout(() => botRevertCache.delete(key), 10000);
}

function consumeBotRevert(memberId, roleId) {
  const key = `${memberId}:${roleId}`;
  if (botRevertCache.has(key)) {
    botRevertCache.delete(key);
    return true;
  }
  return false;
}

function clean(str) {
  return str.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const TOP_ADMIN_KEYWORDS = [
  "founder",
  "owner",
  "developer",
  "management",
  "chief admin",
  "deputy chief",
  "curator of admin",
  "curator of administration"
];

const EXPANDED_FACTIONS = {
  government: { department: "state", keywords: ["government", "goverment", "govt", "gov"] },
  fsb:        { department: "state", keywords: ["fsb"] },
  mia:        { department: "state", keywords: ["mia", "mvd"] },
  traffic:    { department: "state", keywords: ["traffic police", "trafficpolice", "gibdd", "traffic", "tp"] },
  army:       { department: "state", keywords: ["ground forces", "ground force", "groundforces", "groundforce", "army", "gf"] },
  ach:        { department: "state", keywords: ["central hospital arzamas", "hospital arzamas", "arzamas", "ach"] },
  ych:        { department: "state", keywords: ["central hospital yuzhny", "hospital yuzhny", "yuzhny", "ych"] },
  rtv:        { department: "state", keywords: ["rtv", "smi", "rhythm tv"] },
  emercom:    { department: "state", keywords: ["emercom", "emergcom", "mchs"] },
  fsin:       { department: "state", keywords: ["fsin"] },
  reallads:   { department: "crime", keywords: ["real lads", "reallads", "real lad"] },
  tambov:     { department: "crime", keywords: ["tambov"] },
  peaky:      { department: "crime", keywords: ["peaky blinders", "peakyblinders", "peaky"] },
  izmailovo:  { department: "crime", keywords: ["izmailovo", "izmaylovo"] }
};

const RANK_OR_STAFF_WORDS = [
  "curator", "leader", "deputy", "vice", "assistant", "head", "governor",
  "admin", "administrator", "support", "helper", "senior", "high command",
  "moderator", "mod", "chief", "commander", "director", "general", "colonel",
  "major", "captain", "sergeant", "lieutenant", "private", "cadet", "trainee",
  "intern", "recruit", "bull", "hobo", "wannabe", "made man", "brigadier",
  "watchman", "boss", "overseer", "doctor", "surgeon", "nurse", "paramedic",
  "editor", "journalist", "inspector", "guard", "warden", "judge", "minister",
  "staff", "rank"
];

function getRoleFaction(roleName) {
  const normalized = clean(roleName).replace(/[^a-z0-9]+/g, " ").trim();
  const compact = normalized.replace(/\s+/g, "");

  for (const [key, data] of Object.entries(EXPANDED_FACTIONS)) {
    for (const kw of data.keywords) {
      if (kw.includes(" ") || kw.length >= 5) {
        const kwCompact = kw.replace(/\s+/g, "");
        if (normalized.includes(kw) || compact.includes(kwCompact)) {
          return { key, department: data.department };
        }
      } else {
        const regex = new RegExp(`\\b${kw}\\b`);
        if (regex.test(normalized)) {
          return { key, department: data.department };
        }
      }
    }
  }
  return null;
}

// Skip Audit Log checks on plain public Citizen roles so 300-player launch causes zero lag
function isPlainCitizenRole(role) {
  if (!role || /\d/.test(role.name)) return false;
  const faction = getRoleFaction(role.name);
  if (!faction) return false;
  const n = clean(role.name).replace(/[^a-z0-9]+/g, " ").trim();
  return !RANK_OR_STAFF_WORDS.some((w) => new RegExp(`\\b${w}\\b`).test(n));
}

function isAnyLeaderRole(roleName) {
  const n = clean(roleName).replace(/[^a-z0-9]+/g, " ").trim();
  if (/\b(curator|admin|administrator|support|helper|deputy|vice|assistant)\b/.test(n)) {
    return false;
  }
  return (
    /\bleader\b/.test(n) ||
    n.includes("head doctor") ||
    n.includes("head of fsin") ||
    /\bgovernor\b/.test(n)
  );
}

function isAnySupportRole(roleName) {
  const n = clean(roleName).replace(/[^a-z0-9]+/g, " ").trim();
  return /\b(support|helper)\b/.test(n);
}

function isRoleAllowedForExecutor(executor, role, guild) {
  if (!role || role.managed || role.id === guild.id) return false;

  const botMaxPos = guild.members.me.roles.highest.position;
  if (role.position >= botMaxPos) return false;

  if (executor.id === guild.ownerId) return true;

  const executorRoles = executor.roles.cache;
  const executorMaxPos = executor.roles.highest.position;

  if (role.position >= executorMaxPos) return false;

  const isTopAdmin = executorRoles.some((r) =>
    TOP_ADMIN_KEYWORDS.some((kw) => clean(r.name).includes(kw))
  );
  if (isTopAdmin) return true;

  const targetClean = clean(role.name);
  const targetIsCurator = /\bcurator\b/.test(targetClean.replace(/[^a-z0-9]+/g, " "));
  const targetIsLeader = isAnyLeaderRole(role.name);
  const targetIsSupport = isAnySupportRole(role.name);

  if (targetIsCurator) return false;

  let isStateDeptCurator = false;
  let isCrimeDeptCurator = false;
  let isSupportCurator = false;
  const curatedFactions = new Set();

  for (const r of executorRoles.values()) {
    const n = clean(r.name).replace(/[^a-z0-9]+/g, " ").trim();
    if (!/\bcurator\b/.test(n)) continue;

    if (/\bsupport\b/.test(n)) {
      isSupportCurator = true;
      continue;
    }

    const f = getRoleFaction(r.name);
    if (f) {
      curatedFactions.add(f.key);
    } else {
      if (/\bstate\b/.test(n)) isStateDeptCurator = true;
      if (/\b(crime|ocg)\b/.test(n)) isCrimeDeptCurator = true;
    }
  }

  if (isSupportCurator && targetIsSupport) return true;

  const targetFaction = getRoleFaction(role.name);

  if (targetFaction) {
    if (isStateDeptCurator && targetFaction.department === "state") return true;
    if (isCrimeDeptCurator && targetFaction.department === "crime") return true;
    if (curatedFactions.has(targetFaction.key)) return true;
  }

  if (targetIsLeader) return false;
  if (targetIsSupport) return false;

  const isStaffRole = config.STAFF_ROLE_KEYWORDS.some((kw) =>
    targetClean.includes(clean(kw))
  );
  if (isStaffRole) return false;

  const ledFactions = new Set();
  for (const r of executorRoles.values()) {
    if (isAnyLeaderRole(r.name)) {
      const f = getRoleFaction(r.name);
      if (f) ledFactions.add(f.key);
    }
  }

  if (targetFaction && ledFactions.has(targetFaction.key)) {
    return true;
  }

  return false;
}

function getAllowedRolesForMember(executor, guild) {
  return guild.roles.cache
    .filter((role) => isRoleAllowedForExecutor(executor, role, guild))
    .sort((a, b) => b.position - a.position);
}

async function inspectRecentRoleAuditLog(guild, targetId, hintRoleIds) {
  const delays = [800, 1200, 1500, 2000];
  for (const delay of delays) {
    await sleep(delay);
    const logs = await guild
      .fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 15 })
      .catch((err) => {
        console.log(`[AUDIT LOG ERROR] ${err.message}`);
        return null;
      });
    if (!logs) continue;

    if (hintRoleIds.length > 0) {
      const exact = logs.entries.find((e) => {
        if (e.targetId !== targetId || !e.executorId || !e.changes) return false;
        return e.changes.some(
          (ch) =>
            (ch.key === "$add" || ch.key === "$remove") &&
            Array.isArray(ch.new) &&
            ch.new.some((item) => hintRoleIds.includes(item.id))
        );
      });
      if (exact) return exact;
    }

    const recentLatest = logs.entries.find(
      (e) =>
        e.targetId === targetId &&
        e.executorId &&
        Date.now() - e.createdTimestamp < 15000
    );
    if (recentLatest) return recentLatest;
  }
  return null;
}

async function sendRoleMenu(interaction, targetMember) {
  const guild = interaction.guild;
  const allowedRoles = [...getAllowedRolesForMember(interaction.member, guild).values()];

  if (allowedRoles.length === 0) {
    return interaction.editReply({
      content: "You do not have Chain of Command authority to assign or remove any roles."
    });
  }

  const chunks = [];
  for (let i = 0; i < allowedRoles.length && chunks.length < 5; i += 25) {
    chunks.push(allowedRoles.slice(i, i + 25));
  }

  const rows = chunks.map((chunk, idx) => {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`coc_roles:${idx}:${targetMember.id}`)
      .setPlaceholder(
        chunks.length > 1
          ? `Roles List ${idx + 1} (${chunk[0].name} ...)`
          : `Select or unselect roles for ${targetMember.user.username}`
      )
      .setMinValues(0)
      .setMaxValues(chunk.length)
      .addOptions(
        chunk.map((r) => ({
          label: r.name.slice(0, 100),
          value: r.id,
          default: targetMember.roles.cache.has(r.id)
        }))
      );
    return new ActionRowBuilder().addComponents(menu);
  });

  return interaction.editReply({
    content: `Roles under your CoC authority for **${targetMember.user.username}** (checked = add, unchecked = remove):`,
    components: rows
  });
}

client.once("clientReady", async () => {
  const guild = await client.guilds.fetch(config.GUILD_ID);
  await guild.roles.fetch();

  const slashCmd = new SlashCommandBuilder()
    .setName("roles")
    .setDescription("Manage player roles according to the Chain of Command")
    .addUserOption((opt) =>
      opt.setName("player").setDescription("Select the player whose roles you want to update").setRequired(true)
    );

  const profileContextCmd = new ContextMenuCommandBuilder()
    .setName("Manage CoC Roles")
    .setType(ApplicationCommandType.User);

  await guild.commands.set([slashCmd, profileContextCmd]);
  console.log(`${client.user.tag} 24/7 Cloud CoC Guard is active.`);
});

client.on("guildMemberUpdate", async (oldMember, newMember) => {
  try {
    let addedRoles = [];
    let removedRoles = [];

    if (!oldMember.partial) {
      addedRoles = [...newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id)).values()];
      removedRoles = [...oldMember.roles.cache.filter((r) => !newMember.roles.cache.has(r.id)).values()];

      // High-crowd protection: ignore public citizen role toggles
      const nonCitizenChanges = [...addedRoles, ...removedRoles].filter((r) => !isPlainCitizenRole(r));
      if (nonCitizenChanges.length === 0) return;
    }

    const hintIds = [...addedRoles.map((r) => r.id), ...removedRoles.map((r) => r.id)];
    if (!oldMember.partial && hintIds.length === 0) return;

    const entry = await inspectRecentRoleAuditLog(newMember.guild, newMember.id, hintIds);
    if (!entry || !entry.executorId || entry.executorId === client.user.id) return;

    if (oldMember.partial && Array.isArray(entry.changes)) {
      for (const ch of entry.changes) {
        if (ch.key === "$add" && Array.isArray(ch.new)) {
          for (const item of ch.new) {
            const roleObj = newMember.guild.roles.cache.get(item.id);
            if (roleObj && newMember.roles.cache.has(roleObj.id)) addedRoles.push(roleObj);
          }
        }
        if (ch.key === "$remove" && Array.isArray(ch.new)) {
          for (const item of ch.new) {
            const roleObj = newMember.guild.roles.cache.get(item.id);
            if (roleObj && !newMember.roles.cache.has(roleObj.id)) removedRoles.push(roleObj);
          }
        }
      }
    }

    addedRoles = addedRoles.filter((r) => !consumeBotRevert(newMember.id, r.id));
    removedRoles = removedRoles.filter((r) => !consumeBotRevert(newMember.id, r.id));

    if (addedRoles.length === 0 && removedRoles.length === 0) return;

    const executorMember = await newMember.guild.members.fetch(entry.executorId).catch(() => null);
    if (!executorMember || executorMember.user.bot) return;

    const isOwnerOrChief =
      executorMember.id === newMember.guild.ownerId ||
      executorMember.roles.cache.some((r) => TOP_ADMIN_KEYWORDS.some((kw) => clean(r.name).includes(kw)));

    if (isOwnerOrChief) return;

    const validAdded = [];
    const blockedAdded = [];
    const validRemoved = [];
    const blockedRemoved = [];

    for (const role of addedRoles) {
      if (isRoleAllowedForExecutor(executorMember, role, newMember.guild)) {
        validAdded.push(role);
      } else {
        blockedAdded.push(role);
      }
    }

    for (const role of removedRoles) {
      if (isRoleAllowedForExecutor(executorMember, role, newMember.guild)) {
        validRemoved.push(role);
      } else {
        blockedRemoved.push(role);
      }
    }

    if (blockedAdded.length > 0) {
      for (const r of blockedAdded) markBotRevert(newMember.id, r.id);
      await newMember.roles
        .remove(blockedAdded.map((r) => r.id), "CoC Guard: Blocked unauthorized role")
        .catch(() => {});
    }

    if (blockedRemoved.length > 0) {
      for (const r of blockedRemoved) markBotRevert(newMember.id, r.id);
      await newMember.roles
        .add(blockedRemoved.map((r) => r.id), "CoC Guard: Reverted unauthorized removal")
        .catch(() => {});
    }

    if (config.LOG_CHANNEL_ID) {
      const logChannel = newMember.guild.channels.cache.get(config.LOG_CHANNEL_ID);
      if (logChannel) {
        if (validAdded.length > 0 || validRemoved.length > 0) {
          const embed = new EmbedBuilder()
            .setTitle("Profile Role Update (Allowed)")
            .setColor(0x57f287)
            .addFields(
              { name: "Action By", value: `${executorMember} (${executorMember.displayName})`, inline: true },
              { name: "Target Player", value: `${newMember} (${newMember.displayName})`, inline: true },
              { name: "Added", value: validAdded.map((r) => `<@&${r.id}>`).join(", ") || "None" },
              { name: "Removed", value: validRemoved.map((r) => `<@&${r.id}>`).join(", ") || "None" }
            )
            .setTimestamp();
          await logChannel.send({ embeds: [embed] }).catch(() => {});
        }

        if (blockedAdded.length > 0 || blockedRemoved.length > 0) {
          const warnEmbed = new EmbedBuilder()
            .setTitle("CoC Violation Blocked (Auto-Reverted)")
            .setColor(0xed4245)
            .addFields(
              { name: "Attempted By", value: `${executorMember} (${executorMember.displayName})`, inline: true },
              { name: "Target Player", value: `${newMember} (${newMember.displayName})`, inline: true },
              { name: "Blocked Add", value: blockedAdded.map((r) => `<@&${r.id}>`).join(", ") || "None" },
              { name: "Blocked Remove", value: blockedRemoved.map((r) => `<@&${r.id}>`).join(", ") || "None" }
            )
            .setTimestamp();
          await logChannel.send({ embeds: [warnEmbed] }).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.error("Guard Error:", err.message);
  }
});

client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === "roles") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const targetUser = interaction.options.getUser("player");
      const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      if (!targetMember) return interaction.editReply({ content: "Player not found on this server." });
      return await sendRoleMenu(interaction, targetMember);
    }

    if (interaction.isUserContextMenuCommand() && interaction.commandName === "Manage CoC Roles") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const targetMember = await interaction.guild.members.fetch(interaction.targetId).catch(() => null);
      if (!targetMember) return interaction.editReply({ content: "Player not found on this server." });
      return await sendRoleMenu(interaction, targetMember);
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("coc_roles:")) {
      await interaction.deferUpdate();
      const [, chunkIdxStr, targetId] = interaction.customId.split(":");
      const chunkIdx = Number(chunkIdxStr);
      const targetMember = await interaction.guild.members.fetch(targetId);

      const allowedRoles = [...getAllowedRolesForMember(interaction.member, interaction.guild).values()];
      const currentChunk = allowedRoles.slice(chunkIdx * 25, (chunkIdx + 1) * 25);
      const chunkRoleIds = currentChunk.map((r) => r.id);

      const selectedIds = interaction.values;
      const toAdd = selectedIds.filter((id) => chunkRoleIds.includes(id) && !targetMember.roles.cache.has(id));
      const toRemove = chunkRoleIds.filter((id) => targetMember.roles.cache.has(id) && !selectedIds.includes(id));

      if (toAdd.length > 0) {
        for (const id of toAdd) markBotRevert(targetMember.id, id);
        await targetMember.roles.add(toAdd);
      }
      if (toRemove.length > 0) {
        for (const id of toRemove) markBotRevert(targetMember.id, id);
        await targetMember.roles.remove(toRemove);
      }

      if ((toAdd.length > 0 || toRemove.length > 0) && config.LOG_CHANNEL_ID) {
        const logChannel = interaction.guild.channels.cache.get(config.LOG_CHANNEL_ID);
        if (logChannel) {
          const embed = new EmbedBuilder()
            .setTitle("CoC Menu Role Update")
            .setColor(0x57f287)
            .addFields(
              { name: "Action By", value: `${interaction.user} (${interaction.member.displayName})`, inline: true },
              { name: "Target Player", value: `${targetMember} (${targetMember.displayName})`, inline: true },
              { name: "Added", value: toAdd.map((id) => `<@&${id}>`).join(", ") || "None" },
              { name: "Removed", value: toRemove.map((id) => `<@&${id}>`).join(", ") || "None" }
            )
            .setTimestamp();
          await logChannel.send({ embeds: [embed] }).catch(() => {});
        }
      }

      return await interaction.editReply({
        content: `Roles for **${targetMember.user.username}** have been updated.`,
        components: []
      });
    }
  } catch (err) {
    console.error("Interaction Error:", err.message);
  }
});

client.on("error", (err) => console.error("Client Error:", err.message));
process.on("unhandledRejection", (err) => console.error("Unhandled Rejection:", err.message));

client.login(config.TOKEN);