const { ApiError, ERROR_CODES, isApiError } = require('../../common/errors.js');
const {
  COLLECTIONS,
  getDocument
} = require('../../common/database.js');
const {
  createTeamId,
  createWarehouseId,
  createMembershipId
} = require('../../common/idempotency.js');
const {
  validateTeamCreateInput,
  validateTeamDisplayNameInput,
  validateTeamMineListInput,
  validateTeamSwitchInput
} = require('../../common/validators.js');
const { requireCurrentTeamAccess, requireRole } = require('../../common/permissions.js');
const { getCurrentTeamState } = require('../user/user-service.js');
const { buildBootstrapResponse, presentTeam } = require('../../common/presenters.js');

const TEAM_LIST_PHASES = ['active', 'pending'];

function isCompleteExistingTeam(team, warehouse, membership, user) {
  return Boolean(
    team && team.status === 'active' &&
    warehouse && team.defaultWarehouseId === warehouse._id &&
    warehouse.teamId === team._id && warehouse.status === 'active' && warehouse.isDefault === true &&
    membership && membership.teamId === team._id && membership.userId === user._id &&
    membership.status === 'active' && membership.role === 'owner'
  );
}

async function createTeam(db, user, rawInput) {
  const input = validateTeamCreateInput(rawInput);
  const teamId = createTeamId(user._id, input.requestKey);
  const warehouseId = createWarehouseId(teamId);
  const membershipId = createMembershipId(teamId, user._id);

  try {
    await db.runTransaction(async (transaction) => {
      const lockedUser = await getDocument(transaction, COLLECTIONS.USERS, user._id);
      if (!lockedUser) {
        throw new ApiError(ERROR_CODES.USER_NOT_FOUND, '当前用户尚未初始化。');
      }
      if (lockedUser.status !== 'active') {
        throw new ApiError(ERROR_CODES.USER_DISABLED, '当前用户已停用。');
      }

      const existingTeam = await getDocument(transaction, COLLECTIONS.TEAMS, teamId);
      if (existingTeam) {
        const existingWarehouse = await getDocument(transaction, COLLECTIONS.WAREHOUSES, warehouseId);
        const existingMembership = await getDocument(transaction, COLLECTIONS.TEAM_MEMBERS, membershipId);
        if (existingTeam.ownerId !== user._id || existingTeam.createRequestKey !== input.requestKey) {
          throw new ApiError(ERROR_CODES.DUPLICATE_REQUEST, '请求标识已被占用。');
        }
        if (!isCompleteExistingTeam(existingTeam, existingWarehouse, existingMembership, lockedUser)) {
          throw new ApiError(ERROR_CODES.DUPLICATE_REQUEST, '团队创建记录不完整，请联系管理员处理。');
        }
        if (lockedUser.currentTeamId !== teamId || lockedUser.currentWarehouseId !== warehouseId) {
          await transaction.collection(COLLECTIONS.USERS).doc(lockedUser._id).update({
            data: {
              currentTeamId: teamId,
              currentWarehouseId: warehouseId,
              updatedAt: db.serverDate()
            }
          });
        }
        return { teamId, idempotent: true };
      }

      const now = db.serverDate();

      await transaction.collection(COLLECTIONS.TEAMS).doc(teamId).set({
        data: {
          name: input.name,
          ownerId: lockedUser._id,
          defaultWarehouseId: '',
          activeProductCount: 0,
          nextMemberSequence: 2,
          status: 'active',
          createRequestKey: input.requestKey,
          createdAt: now,
          updatedAt: now,
          deletedAt: null
        }
      });
      await transaction.collection(COLLECTIONS.WAREHOUSES).doc(warehouseId).set({
        data: {
          teamId,
          name: input.warehouseName,
          description: '',
          isDefault: true,
          status: 'active',
          createdBy: lockedUser._id,
          createdAt: now,
          updatedAt: now,
          deletedAt: null
        }
      });
      await transaction.collection(COLLECTIONS.TEAMS).doc(teamId).update({
        data: {
          defaultWarehouseId: warehouseId,
          updatedAt: now
        }
      });
      await transaction.collection(COLLECTIONS.TEAM_MEMBERS).doc(membershipId).set({
        data: {
          teamId,
          userId: lockedUser._id,
          role: 'owner',
          status: 'active',
          memberSequence: 1,
          memberCode: '001',
          memberCodeAssignedAt: now,
          invitedBy: null,
          joinedAt: now,
          createdAt: now,
          updatedAt: now,
          removedAt: null
        }
      });
      await transaction.collection(COLLECTIONS.USERS).doc(lockedUser._id).update({
        data: {
          currentTeamId: teamId,
          currentWarehouseId: warehouseId,
          updatedAt: now
        }
      });

      return { teamId, idempotent: false };
    }, 5);

    const updatedUser = await getDocument(db, COLLECTIONS.USERS, user._id);
    const state = await getCurrentTeamState(db, updatedUser);
    return buildBootstrapResponse(state);
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw new ApiError(ERROR_CODES.DATABASE_ERROR, '团队创建失败，请稍后重试。');
  }
}

async function getCurrentTeam(db, user) {
  const access = await requireCurrentTeamAccess(db, user);
  return buildBootstrapResponse({
    user,
    membership: access.membership,
    team: access.team,
    warehouse: access.warehouse
  });
}

function encodeTeamListCursor(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeTeamListCursor(cursor, statusesKey) {
  if (!cursor) {
    return { phase: TEAM_LIST_PHASES[0], afterId: '', currentIncluded: false };
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!parsed || !TEAM_LIST_PHASES.includes(parsed.phase) ||
        typeof parsed.afterId !== 'string' || parsed.statusesKey !== statusesKey) {
      throw new Error('invalid cursor');
    }
    return parsed;
  } catch (error) {
    throw new ApiError(ERROR_CODES.INVALID_CURSOR, '团队列表游标无效或筛选条件已变化。');
  }
}

async function presentOwnTeamMembership(db, user, membership, isCurrent) {
  if (!membership || membership.userId !== user._id ||
      !['active', 'pending'].includes(membership.status)) {
    return null;
  }
  const team = await getDocument(db, COLLECTIONS.TEAMS, membership.teamId);
  if (!team || team.status !== 'active' || !team.defaultWarehouseId) {
    return null;
  }
  const warehouse = await getDocument(db, COLLECTIONS.WAREHOUSES, team.defaultWarehouseId);
  if (!warehouse || warehouse.teamId !== team._id || warehouse.status !== 'active') {
    return null;
  }
  return {
    teamId: team._id,
    teamName: team.name,
    role: membership.role,
    membershipStatus: membership.status,
    isCurrent: Boolean(isCurrent && membership.status === 'active'),
    warehouseId: warehouse._id,
    warehouseName: warehouse.name,
    joinedAt: membership.status === 'active' ? (membership.joinedAt || null) : null,
    pendingAt: membership.status === 'pending'
      ? (membership.appliedAt || membership.createdAt || null)
      : null,
    canSwitch: membership.status === 'active'
  };
}

async function queryMembershipPage(db, userId, status, afterId, limit) {
  const where = { userId, status };
  if (afterId) {
    where._id = db.command.gt(afterId);
  }
  const result = await db.collection(COLLECTIONS.TEAM_MEMBERS)
    .where(where)
    .orderBy('_id', 'asc')
    .limit(limit)
    .get();
  return result.data || [];
}

async function listOwnTeams(db, user, rawInput) {
  const input = validateTeamMineListInput(rawInput);
  const statusesKey = input.statuses.slice().sort().join(',');
  const cursor = decodeTeamListCursor(input.cursor, statusesKey);
  const items = [];
  let phaseIndex = TEAM_LIST_PHASES.indexOf(cursor.phase);
  let afterId = cursor.afterId;
  let currentIncluded = Boolean(cursor.currentIncluded);

  if (!currentIncluded && input.statuses.includes('active') && user.currentTeamId) {
    const membership = await getDocument(
      db,
      COLLECTIONS.TEAM_MEMBERS,
      createMembershipId(user.currentTeamId, user._id)
    );
    const currentItem = await presentOwnTeamMembership(db, user, membership, true);
    if (currentItem) {
      items.push(currentItem);
    }
    currentIncluded = true;
  }

  while (phaseIndex < TEAM_LIST_PHASES.length) {
    const phase = TEAM_LIST_PHASES[phaseIndex];
    if (!input.statuses.includes(phase)) {
      phaseIndex += 1;
      afterId = '';
      continue;
    }
    const remaining = input.limit - items.length;
    if (remaining <= 0) {
      return {
        items,
        nextCursor: encodeTeamListCursor({ phase, afterId, currentIncluded, statusesKey })
      };
    }
    const batch = await queryMembershipPage(db, user._id, phase, afterId, Math.min(100, remaining + 20));
    let lastScannedId = afterId;
    for (const membership of batch) {
      const beforeMembershipId = lastScannedId;
      const isStoredCurrent = phase === 'active' && membership.teamId === user.currentTeamId;
      const item = isStoredCurrent && currentIncluded
        ? null
        : await presentOwnTeamMembership(db, user, membership, isStoredCurrent);
      if (item && items.length >= input.limit) {
        return {
          items,
          nextCursor: encodeTeamListCursor({
            phase,
            afterId: beforeMembershipId,
            currentIncluded,
            statusesKey
          })
        };
      }
      lastScannedId = membership._id;
      if (item) {
        items.push(item);
      }
    }
    afterId = lastScannedId;
    if (batch.length === Math.min(100, remaining + 20)) {
      return {
        items,
        nextCursor: encodeTeamListCursor({ phase, afterId, currentIncluded, statusesKey })
      };
    }
    phaseIndex += 1;
    afterId = '';
  }

  return { items, nextCursor: null };
}

async function switchTeam(db, user, rawInput) {
  const input = validateTeamSwitchInput(rawInput);
  try {
    await db.runTransaction(async (transaction) => {
      const lockedUser = await getDocument(transaction, COLLECTIONS.USERS, user._id);
      if (!lockedUser || lockedUser.status !== 'active') {
        throw new ApiError(ERROR_CODES.USER_DISABLED, '当前用户不可用。');
      }
      if (lockedUser.teamSwitchRequestKey === input.requestKey &&
          lockedUser.teamSwitchTargetTeamId !== input.targetTeamId) {
        throw new ApiError(ERROR_CODES.DUPLICATE_REQUEST, '请求标识已用于其他团队切换。');
      }
      const membership = await getDocument(
        transaction,
        COLLECTIONS.TEAM_MEMBERS,
        createMembershipId(input.targetTeamId, lockedUser._id)
      );
      if (!membership || membership.userId !== lockedUser._id ||
          membership.teamId !== input.targetTeamId || membership.status !== 'active') {
        throw new ApiError(ERROR_CODES.MEMBERSHIP_NOT_ACTIVE, '目标团队成员关系不可用于切换。');
      }
      const team = await getDocument(transaction, COLLECTIONS.TEAMS, input.targetTeamId);
      if (!team || team.status !== 'active') {
        throw new ApiError(ERROR_CODES.TEAM_NOT_ACTIVE, '目标团队不可用。');
      }
      const warehouse = team.defaultWarehouseId
        ? await getDocument(transaction, COLLECTIONS.WAREHOUSES, team.defaultWarehouseId)
        : null;
      if (!warehouse || warehouse.teamId !== team._id || warehouse.status !== 'active') {
        throw new ApiError(ERROR_CODES.WAREHOUSE_NOT_ACTIVE, '目标团队默认仓库不可用。');
      }
      if (lockedUser.currentTeamId === team._id && lockedUser.currentWarehouseId === warehouse._id) {
        return;
      }
      if (lockedUser.teamSwitchRequestKey === input.requestKey) {
        throw new ApiError(ERROR_CODES.DUPLICATE_REQUEST, '该切换请求已经处理，当前上下文已变化。');
      }
      await transaction.collection(COLLECTIONS.USERS).doc(lockedUser._id).update({
        data: {
          currentTeamId: team._id,
          currentWarehouseId: warehouse._id,
          teamSwitchRequestKey: input.requestKey,
          teamSwitchTargetTeamId: team._id,
          updatedAt: db.serverDate()
        }
      });
    }, 5);
    const updatedUser = await getDocument(db, COLLECTIONS.USERS, user._id);
    const state = await getCurrentTeamState(db, updatedUser);
    if (!state.team || !state.warehouse) {
      throw new ApiError(ERROR_CODES.NO_ACTIVE_TEAM, '切换后的团队上下文无效。');
    }
    return buildBootstrapResponse(state);
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw new ApiError(ERROR_CODES.DATABASE_ERROR, '团队切换失败，请稍后重试。');
  }
}

async function updateDisplayName(db, user, rawInput) {
  const input = validateTeamDisplayNameInput(rawInput);
  const access = await requireCurrentTeamAccess(db, user);
  requireRole(access.membership, 'owner');
  try {
    await db.runTransaction(async (transaction) => {
      const lockedUser = await getDocument(transaction, COLLECTIONS.USERS, user._id);
      const team = await getDocument(transaction, COLLECTIONS.TEAMS, access.team._id);
      const membership = await getDocument(
        transaction,
        COLLECTIONS.TEAM_MEMBERS,
        access.membership._id
      );
      if (!lockedUser || lockedUser.status !== 'active') {
        throw new ApiError(ERROR_CODES.USER_DISABLED, '当前用户不可用。');
      }
      if (!team || team.status !== 'active' || team.ownerId !== user._id) {
        throw new ApiError(ERROR_CODES.TEAM_NOT_ACTIVE, '当前团队不可用。');
      }
      requireRole(membership, 'owner');
      await transaction.collection(COLLECTIONS.TEAMS).doc(team._id).update({
        data: {
          name: input.displayName,
          updatedAt: db.serverDate()
        }
      });
    }, 5);
    return {
      team: presentTeam(await getDocument(db, COLLECTIONS.TEAMS, access.team._id))
    };
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw new ApiError(ERROR_CODES.DATABASE_ERROR, '团队名称更新失败，请稍后重试。');
  }
}

module.exports = {
  createTeam,
  getCurrentTeam,
  listOwnTeams,
  switchTeam,
  encodeTeamListCursor,
  decodeTeamListCursor,
  presentOwnTeamMembership,
  updateDisplayName,
  isCompleteExistingTeam
};
