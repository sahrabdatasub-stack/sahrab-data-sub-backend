const STAFF_ROLE_RANK = {
  CUSTOMER: 0,
  AGENT: 1,
  TEAM_LEADER: 2,
  STATE_MANAGER: 3,
  ADMIN: 4,
  CEO: 5
};

const ROLE_LEVELS = Object.freeze({
  CEO: 1,
  ADMIN: 2,
  STATE_MANAGER: 3,
  TEAM_LEADER: 4,
  AGENT: 5,
  CUSTOMER: 6
});

const STAFF_ROLES = new Set([
  "AGENT",
  "TEAM_LEADER",
  "STATE_MANAGER",
  "ADMIN",
  "CEO"
]);

const RECRUITMENT_BY_ROLE = {
  CEO: new Set(["ADMIN", "STATE_MANAGER", "TEAM_LEADER", "AGENT"]),
  ADMIN: new Set(["STATE_MANAGER", "TEAM_LEADER", "AGENT"]),
  STATE_MANAGER: new Set(["TEAM_LEADER", "AGENT"]),
  TEAM_LEADER: new Set(["AGENT"]),
  AGENT: new Set(),
  CUSTOMER: new Set()
};

function canRecruit(recruiterRole, targetRole) {
  return Boolean(
    RECRUITMENT_BY_ROLE[recruiterRole]?.has(targetRole)
  );
}

function isStaffRole(role) {
  return STAFF_ROLES.has(role);
}

function isHigherRole(sourceRole, targetRole) {
  return (STAFF_ROLE_RANK[sourceRole] ?? -1) >
    (STAFF_ROLE_RANK[targetRole] ?? -1);
}

function isCircularRelation(targetId, recruitedById, parentAncestryIds) {
  if (!targetId || !recruitedById) {
    return false;
  }

  if (targetId === recruitedById) {
    return true;
  }

  return (parentAncestryIds || []).includes(targetId);
}

module.exports = {
  STAFF_ROLES,
  STAFF_ROLE_RANK,
  ROLE_LEVELS,
  RECRUITMENT_BY_ROLE,
  canRecruit,
  isStaffRole,
  isHigherRole,
  isCircularRelation
};
