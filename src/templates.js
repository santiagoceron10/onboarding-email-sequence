import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';
import { config } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const emailsDir = path.join(__dirname, 'emails');

// Compile templates once at module load rather than per-send.
function loadTemplate(file) {
  const source = fs.readFileSync(path.join(emailsDir, file), 'utf8');
  return Handlebars.compile(source);
}

const templates = {
  thankyou: loadTemplate('thankyou.hbs'),
  nextsteps: loadTemplate('nextsteps.hbs'),
};

/**
 * Derive a first name from a full name.
 * Falls back to a warm generic greeting when the name is missing/blank.
 */
export function firstNameFrom(fullName) {
  if (!fullName || typeof fullName !== 'string' || fullName.trim() === '') {
    return 'there';
  }
  return fullName.trim().split(/\s+/)[0];
}

// Shared merge fields sourced from config.
function baseVars(firstName) {
  return {
    firstName,
    calendlyLink: config.content.calendlyLink,
    callLength: config.content.callLength,
    companyName: config.content.companyName,
    yourName: config.content.yourName,
    yourTitle: config.content.yourTitle,
  };
}

export function buildThankYou({ name }) {
  const firstName = firstNameFrom(name);
  return {
    subject: "Thank you — we're glad to be working together",
    html: templates.thankyou(baseVars(firstName)),
  };
}

export function buildNextSteps({ name }) {
  const firstName = firstNameFrom(name);
  return {
    subject: "Your next step: let's schedule your onboarding call",
    html: templates.nextsteps(baseVars(firstName)),
  };
}
