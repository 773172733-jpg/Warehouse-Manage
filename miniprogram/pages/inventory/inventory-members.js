const avatarCatalog = require('../../constants/member-avatars.js');

const MAX_VISIBLE_MEMBERS = 3;
const MEMBER_ROLES = ['owner', 'admin', 'viewer'];

function mapActiveMember(member) {
  if (!member || !member.id || member.status !== 'active') {
    return null;
  }
  const id = String(member.id);
  const avatarKey = avatarCatalog.normalizeAvatarKey(member.avatarKey, id);
  return {
    id,
    displayName: String(member.displayName || '').trim() || '微信用户',
    avatarKey,
    avatarPath: avatarCatalog.getAvatarPath(avatarKey, id),
    role: MEMBER_ROLES.includes(member.role) ? member.role : 'viewer',
    isCurrentUser: Boolean(member.isCurrentUser)
  };
}

function buildMemberEntryModel(response) {
  const source = response && Array.isArray(response.members) ? response.members : [];
  const members = source.map(mapActiveMember).filter(Boolean);
  return {
    visibleMembers: members.slice(0, MAX_VISIBLE_MEMBERS),
    total: members.length,
    overflow: Math.max(0, members.length - MAX_VISIBLE_MEMBERS)
  };
}

module.exports = {
  MAX_VISIBLE_MEMBERS,
  mapActiveMember,
  buildMemberEntryModel
};
