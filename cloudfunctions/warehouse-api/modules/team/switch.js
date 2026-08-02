const { requireUser } = require('../../common/auth.js');
const { getDatabase } = require('../../common/database.js');
const { switchTeam } = require('./team-service.js');

module.exports = async function switchCurrentTeam({ data, cloud, context }) {
  const db = getDatabase(cloud);
  const user = await requireUser(db, context);
  return switchTeam(db, user, data);
};
