const { COLLECTIONS, getDocument } = require('./database.js');
const { getMemberDisplayName } = require('./member-profile.js');

const MEMBER_CODE_WIDTH = 3;
const FIRST_MEMBER_SEQUENCE = 1;
const FIRST_JOINED_MEMBER_SEQUENCE = 2;
const MEMBER_BACKFILL_LIMIT = 100;

function normalizeMemberSequence(value) {
  const sequence = Number(value);
  return Number.isSafeInteger(sequence) && sequence >= FIRST_MEMBER_SEQUENCE
    ? sequence
    : 0;
}

function getStoredMemberSequence(membership) {
  const explicit = normalizeMemberSequence(membership && membership.memberSequence);
  if (explicit) return explicit;
  const code = membership && typeof membership.memberCode === 'string'
    ? membership.memberCode.trim()
    : '';
  return /^\d+$/.test(code) ? normalizeMemberSequence(Number(code)) : 0;
}

function formatMemberCode(sequence) {
  const normalized = normalizeMemberSequence(sequence);
  return normalized ? String(normalized).padStart(MEMBER_CODE_WIDTH, '0') : '';
}

function getMemberCode(membership) {
  return formatMemberCode(getStoredMemberSequence(membership));
}

function getNextMemberSequence(team) {
  const next = normalizeMemberSequence(team && team.nextMemberSequence);
  return Math.max(next || FIRST_JOINED_MEMBER_SEQUENCE, FIRST_JOINED_MEMBER_SEQUENCE);
}

function buildOperatorIdentitySnapshot(membership, user) {
  return {
    operatorMemberCode: getMemberCode(membership),
    operatorNameSnapshot: getMemberDisplayName(membership, user),
    operatorTeamNicknameSnapshot: membership && membership.teamNickname || '',
    operatorAdminNoteSnapshot: membership && membership.adminNote || ''
  };
}

async function assignMembershipCodeInTransaction(transaction, db, team, membership, now) {
  const storedSequence = getStoredMemberSequence(membership);
  if (storedSequence) {
    return membership;
  }
  const sequence = membership.role === 'owner'
    ? FIRST_MEMBER_SEQUENCE
    : getNextMemberSequence(team);
  const memberCode = formatMemberCode(sequence);
  const timestamp = now || db.serverDate();
  await transaction.collection(COLLECTIONS.TEAM_MEMBERS).doc(membership._id).update({
    data: {
      memberSequence: sequence,
      memberCode,
      memberCodeAssignedAt: timestamp,
      updatedAt: timestamp
    }
  });
  if (membership.role !== 'owner') {
    await transaction.collection(COLLECTIONS.TEAMS).doc(team._id).update({
      data: {
        nextMemberSequence: sequence + 1,
        updatedAt: timestamp
      }
    });
  } else if (getNextMemberSequence(team) !== team.nextMemberSequence) {
    await transaction.collection(COLLECTIONS.TEAMS).doc(team._id).update({
      data: {
        nextMemberSequence: getNextMemberSequence(team),
        updatedAt: timestamp
      }
    });
  }
  return Object.assign({}, membership, { memberSequence: sequence, memberCode });
}

function getMembershipTime(membership) {
  const value = membership && (membership.joinedAt || membership.createdAt);
  const date = value instanceof Date ? value : new Date(value || 0);
  const timestamp = date.getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function sortMembershipsForBackfill(left, right) {
  if (left.role === 'owner' && right.role !== 'owner') return -1;
  if (right.role === 'owner' && left.role !== 'owner') return 1;
  const timeDifference = getMembershipTime(left) - getMembershipTime(right);
  return timeDifference || String(left._id).localeCompare(String(right._id));
}

async function ensureTeamMemberCodes(db, teamId) {
  const result = await db.collection(COLLECTIONS.TEAM_MEMBERS)
    .where({ teamId })
    .limit(MEMBER_BACKFILL_LIMIT)
    .get();
  const memberships = (result.data || [])
    .filter((membership) => membership && (
      membership.status === 'active' || membership.joinedAt || getStoredMemberSequence(membership)
    ))
    .sort(sortMembershipsForBackfill);
  if (!memberships.length) return new Map();

  const team = await getDocument(db, COLLECTIONS.TEAMS, teamId);
  const storedComplete = memberships.every((membership) => getStoredMemberSequence(membership));
  const maxStoredSequence = memberships.reduce((maximum, membership) => {
    return Math.max(maximum, getStoredMemberSequence(membership));
  }, 0);
  if (storedComplete && team && getNextMemberSequence(team) > maxStoredSequence) {
    return new Map(memberships.map((membership) => [membership._id, membership]));
  }

  await db.runTransaction(async (transaction) => {
    const lockedTeam = await getDocument(transaction, COLLECTIONS.TEAMS, teamId);
    if (!lockedTeam || lockedTeam.status !== 'active') return;
    const lockedMemberships = (await Promise.all(memberships.map((membership) => {
      return getDocument(transaction, COLLECTIONS.TEAM_MEMBERS, membership._id);
    }))).filter(Boolean).sort(sortMembershipsForBackfill);
    const used = new Set();
    const assignments = [];

    lockedMemberships.forEach((membership) => {
      const sequence = getStoredMemberSequence(membership);
      const validForRole = membership.role === 'owner'
        ? sequence === FIRST_MEMBER_SEQUENCE
        : sequence >= FIRST_JOINED_MEMBER_SEQUENCE;
      if (validForRole && !used.has(sequence)) {
        used.add(sequence);
      } else {
        assignments.push(membership);
      }
    });

    let nextSequence = getNextMemberSequence(lockedTeam);
    const timestamp = db.serverDate();
    for (const membership of assignments) {
      let sequence = membership.role === 'owner' ? FIRST_MEMBER_SEQUENCE : nextSequence;
      while (used.has(sequence)) sequence += 1;
      used.add(sequence);
      if (sequence >= nextSequence) nextSequence = sequence + 1;
      await transaction.collection(COLLECTIONS.TEAM_MEMBERS).doc(membership._id).update({
        data: {
          memberSequence: sequence,
          memberCode: formatMemberCode(sequence),
          memberCodeAssignedAt: timestamp,
          updatedAt: timestamp
        }
      });
    }

    const maximum = Math.max(...Array.from(used), FIRST_MEMBER_SEQUENCE);
    const desiredNext = Math.max(getNextMemberSequence(lockedTeam), maximum + 1);
    if (lockedTeam.nextMemberSequence !== desiredNext) {
      await transaction.collection(COLLECTIONS.TEAMS).doc(teamId).update({
        data: { nextMemberSequence: desiredNext, updatedAt: timestamp }
      });
    }
  }, 5);

  const refreshed = await Promise.all(memberships.map((membership) => {
    return getDocument(db, COLLECTIONS.TEAM_MEMBERS, membership._id);
  }));
  return new Map(refreshed.filter(Boolean).map((membership) => [membership._id, membership]));
}

module.exports = {
  MEMBER_CODE_WIDTH,
  normalizeMemberSequence,
  getStoredMemberSequence,
  formatMemberCode,
  getMemberCode,
  getNextMemberSequence,
  buildOperatorIdentitySnapshot,
  assignMembershipCodeInTransaction,
  ensureTeamMemberCodes,
  sortMembershipsForBackfill
};
