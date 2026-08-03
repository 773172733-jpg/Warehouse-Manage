const { requireUser } = require('../../common/auth.js');
const { getDatabase } = require('../../common/database.js');
const { cancelJoinApplication } = require('./member-service.js');

module.exports = async function joinCancel({ data, cloud, context }) {
  const db = getDatabase(cloud);
  const user = await requireUser(db, context);
  return cancelJoinApplication(db, user, data);
};
