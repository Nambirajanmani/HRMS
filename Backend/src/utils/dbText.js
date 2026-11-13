// Database-specific text matching.
// SQLite's LIKE ignores case for ASCII; PostgreSQL needs mode: 'insensitive' (which SQLite rejects).
// Use like(value) wherever a search should ignore upper/lower case, on either database.
export const isPostgres = /^postgres(ql)?:\/\//i.test(process.env.DATABASE_URL || '');

export const like = (value) => (isPostgres ? { contains: value, mode: 'insensitive' } : { contains: value });
