const TEAM_SCOPED_CACHE_KEYS = [
  'productListCache',
  'productDetailCache',
  'stockSummaryCache',
  'stockRecordsCache',
  'warehouseStockRecordsCache',
  'stockAlertsCache',
  'recycleBinCache',
  'teamMembersCache',
  'productImageUrlCache'
];

function getIdentity(globalData) {
  const source = globalData || {};
  return {
    teamId: source.currentTeam && source.currentTeam.id ? String(source.currentTeam.id) : '',
    warehouseId: source.currentWarehouse && source.currentWarehouse.id
      ? String(source.currentWarehouse.id)
      : '',
    role: source.currentRole ? String(source.currentRole) : ''
  };
}

function hasIdentityChanged(before, after) {
  return before.teamId !== after.teamId ||
    before.warehouseId !== after.warehouseId ||
    before.role !== after.role;
}

function invalidateTeamScopedState(globalData) {
  const target = globalData || {};
  target.inventoryRefreshRequired = false;
  target.stockAlertsRefreshRequired = false;
  target.stockRecordsRefreshRequired = null;
  target.warehouseStockRecordsRefreshRequired = false;
  TEAM_SCOPED_CACHE_KEYS.forEach((key) => {
    target[key] = null;
  });
}

function commitIdentity(globalData, nextValues) {
  const target = globalData || {};
  const before = getIdentity(target);
  target.currentMembership = nextValues.membership || null;
  target.currentTeam = nextValues.team || null;
  target.currentRole = nextValues.membership ? nextValues.membership.role : null;
  target.currentWarehouse = nextValues.warehouse || null;
  const after = getIdentity(target);
  if (hasIdentityChanged(before, after)) {
    target.teamContextVersion = Number(target.teamContextVersion || 0) + 1;
    invalidateTeamScopedState(target);
    return true;
  }
  return false;
}

function getVersion(globalData) {
  return Number(globalData && globalData.teamContextVersion || 0);
}

function capture(globalData) {
  return getVersion(globalData);
}

function isCurrent(globalData, version) {
  return getVersion(globalData) === version;
}

function syncPage(page, globalData, reset) {
  const version = getVersion(globalData);
  const changed = page.teamContextVersion !== version;
  if (changed) {
    page.teamContextVersion = version;
    if (typeof reset === 'function') {
      reset();
    }
  }
  return changed;
}

module.exports = {
  TEAM_SCOPED_CACHE_KEYS,
  getIdentity,
  hasIdentityChanged,
  invalidateTeamScopedState,
  commitIdentity,
  getVersion,
  capture,
  isCurrent,
  syncPage
};
