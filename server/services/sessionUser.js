// Keep session responses small. Face embeddings and angle photos are loaded separately.
const SESSION_USER_FIELDS = '_id name email role adminId teacherId usn institutionType institutionName instituteCode createdByAdmin branch department semester standard pucYear pucDept section division divisionAllocated phone parentsEmail isActive currentSessionId lastActiveAt profileImage profileAngles faceRegistered faceRegisteredAt lastConfidenceScore photoUpdateRequired createdAt';
const AUTH_USER_FIELDS = '_id role email name adminId teacherId usn institutionType institutionName createdByAdmin branch department semester standard pucYear pucDept section division isActive currentSessionId lastActiveAt photoUpdateRequired lastConfidenceScore';
const LOGIN_SESSION_FIELDS = SESSION_USER_FIELDS.split(' ').filter(field => field !== 'profileAngles').join(' ');

function toSessionUser(user) {
  const { profileAngles = {}, currentSessionId, lastActiveAt, ...session } = user;
  session.photoAngleStatus = session.photoAngleStatus || Object.fromEntries(['front', 'left', 'right', 'top', 'bottom']
    .map(angle => [angle, Boolean(profileAngles?.[angle] || (angle === 'front' && session.profileImage))]));
  return session;
}

module.exports = { SESSION_USER_FIELDS, AUTH_USER_FIELDS, LOGIN_SESSION_FIELDS, toSessionUser };
