const { requireUser } = require('../../common/auth.js');
const { getDatabase } = require('../../common/database.js');
const { listOwnTeams } = require('./team-service.js');

module.exports = async function mineList({ data, cloud, context }) {
  const db = getDatabase(cloud);
  const user = await requireUser(db, context);
  return listOwnTeams(db, user, data);
};
