import prisma from "../config/prisma.js";
import { loadRules, localDate, zonedToUtc, syncDay } from "./attendanceEngine.js";

// Error with a message safe to show the employee
class TimeEntryError extends Error {}
export { TimeEntryError };

const startOfToday = (rules) => zonedToUtc(localDate(new Date(), rules.timeZone), "00:00", rules.timeZone);

async function createTimeEntryCheckIn(employeeId) {
  const rules = await loadRules();
  // Only one open check-in per day. An open one from an earlier day stays as a
  // "missing check-out" on that day instead of being closed days later.
  const openToday = await prisma.timeEntry.findFirst({
    where: { employeeId, checkOut: null, checkIn: { gte: startOfToday(rules) } },
  });
  if (openToday) {
    throw new TimeEntryError("You are already checked in. Check out first.");
  }
  const entry = await prisma.timeEntry.create({ data: { employeeId, checkIn: new Date() } });
  await syncDay(employeeId, localDate(entry.checkIn, rules.timeZone), rules);
  return entry;
}

async function createTimeEntryCheckOut(employeeId) {
  const rules = await loadRules();
  const lastEntry = await prisma.timeEntry.findFirst({
    where: { employeeId, checkOut: null, checkIn: { gte: startOfToday(rules) } },
    orderBy: { checkIn: "desc" },
  });
  if (!lastEntry) {
    throw new TimeEntryError("No active check-in found for the user");
  }
  const entry = await prisma.timeEntry.update({
    where: { id: lastEntry.id },
    data: { checkOut: new Date() },
  });
  await syncDay(employeeId, localDate(entry.checkIn, rules.timeZone), rules);
  return entry;
}

async function getTimeEntriesByUser(employeeId) {
  return await prisma.timeEntry.findMany({
    where: { employeeId },
    orderBy: { checkIn: "desc" },
  });
}

export default {
  createTimeEntryCheckIn,
  createTimeEntryCheckOut,
  getTimeEntriesByUser,
};
