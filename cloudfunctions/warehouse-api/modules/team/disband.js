const { requireUser } = require('../../common/auth.js');
const { getDatabase } = require('../../common/database.js');
const { disbandTeam } = require('./member-service.js');

module.exports = async function disband({ data, cloud, context }) {
  const db = getDatabase(cloud);
  const user = await requireUser(db, context);
  return disbandTeam(db, user, data);
};
