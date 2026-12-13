'use strict';

const { SEEDANCE, landscapeVideoInput } = require('../reels/config');

const PLACE = {
  rank: 3,
  name: 'Expedition Everest',
  park: "Disney's Animal Kingdom",
};

const STILL = 'Locked tripod: the camera is completely still, with no pan, no zoom, no dolly, and no drift. Only small motion in the scene, such as guests walking. Do not fill the frame with a close-up of a ride vehicle seat or a dish. Do not redesign the mountain. No still photograph, no presenter, no narration, no added logos, and no invented signs.';

function lockedVideoPrompt(view) {
  if (view === 'attraction') {
    return `Photoreal 16:9 video of the real ${PLACE.name} at ${PLACE.park}, Walt Disney World. Wide shot of the actual load area or the coaster train on the mountain, still readable as Expedition Everest. ${STILL}`;
  }
  return `Photoreal 16:9 video of the real exterior of ${PLACE.name} at ${PLACE.park}, Walt Disney World. Wide shot of the actual snowy mountain, railroad trestle, and guest path in Asia. ${STILL}`;
}

function spokenLine() {
  return `[conversational] Number three is ${PLACE.name} at ${PLACE.park}. This is the big coaster in Asia.`;
}

function buildEverestSample(seconds = 5) {
  if (![5, 6].includes(seconds)) throw new Error('List video shots must be 5 or 6 seconds');
  return [
    {
      view: 'exterior',
      name: PLACE.name,
      park: PLACE.park,
      spoken: spokenLine(),
      endpoint: SEEDANCE,
      input: landscapeVideoInput(lockedVideoPrompt('exterior'), seconds),
    },
    {
      view: 'attraction',
      name: PLACE.name,
      park: PLACE.park,
      spoken: spokenLine(),
      endpoint: SEEDANCE,
      input: landscapeVideoInput(lockedVideoPrompt('attraction'), seconds),
    },
  ];
}

module.exports = { PLACE, buildEverestSample, lockedVideoPrompt, spokenLine };
