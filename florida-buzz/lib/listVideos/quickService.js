'use strict';

const { SEEDANCE, landscapeVideoInput } = require('../reels/config');

// Guest-consensus order compiled December 5, 2026 from published 2026
// quick-service rankings. Spoken lines name the place and the dish.
// They do not quote another site's percentage or a price.
const PLACES = [
  { rank: 1, name: "Satu'li Canteen", park: "Disney's Animal Kingdom", dish: 'the build-your-own bowl' },
  { rank: 2, name: 'Flame Tree Barbecue', park: "Disney's Animal Kingdom", dish: 'the ribs and pulled pork' },
  { rank: 3, name: 'Regal Eagle Smokehouse', park: 'EPCOT', dish: 'the smoked barbecue platter' },
  { rank: 4, name: "Woody's Lunch Box", park: "Disney's Hollywood Studios", dish: 'the totchos' },
  { rank: 5, name: 'Docking Bay 7 Food and Cargo', park: "Disney's Hollywood Studios", dish: 'the fried chicken' },
  { rank: 6, name: 'Columbia Harbour House', park: 'Magic Kingdom', dish: 'the lobster roll' },
  { rank: 7, name: 'The Polite Pig', park: 'Disney Springs', dish: 'the barbecue platter' },
  { rank: 8, name: 'Les Halles Boulangerie-Patisserie', park: 'EPCOT', dish: 'the quiche and pastries' },
  { rank: 9, name: 'ABC Commissary', park: "Disney's Hollywood Studios", dish: 'the Mediterranean platter' },
  { rank: 10, name: 'Pecos Bill Tall Tale Inn and Cafe', park: 'Magic Kingdom', dish: 'the burrito bowl' },
];

const VIEWS = ['exterior', 'interior'];

function lockedVideoPrompt(place, view = 'exterior') {
  const still = 'Locked tripod: the camera is completely still, with no pan, no zoom, no dolly, and no drift. Only small motion in the scene, such as guests walking. Do not fill the frame with a close-up of a dish. Do not redesign the building. No still photograph, no presenter, no narration, no added logos, and no invented signs.';
  if (view === 'interior') {
    return `Photoreal 16:9 video of the real interior of ${place.name} at ${place.park}, Walt Disney World. Wide shot of the actual dining room, queue, and service counter as a guest would see them. ${still}`;
  }
  return `Photoreal 16:9 video of the real exterior of ${place.name} at ${place.park}, Walt Disney World. Wide shot of the actual restaurant building, entrance, and outdoor seating. ${still}`;
}

function spokenLine(place) {
  const lead = place.rank === 1 ? 'Number one' : `Number ${place.rank}`;
  return `${lead} is ${place.name} at ${place.park}. People go for ${place.dish}.`;
}

function buildQuickServiceVideos(seconds = 5) {
  if (![5, 6].includes(seconds)) throw new Error('List video shots must be 5 or 6 seconds');
  return PLACES.flatMap((place) => VIEWS.map((view) => ({
    rank: place.rank,
    view,
    name: place.name,
    park: place.park,
    dish: place.dish,
    spoken: spokenLine(place),
    endpoint: SEEDANCE,
    input: landscapeVideoInput(lockedVideoPrompt(place, view), seconds),
  })));
}

module.exports = { PLACES, VIEWS, buildQuickServiceVideos, lockedVideoPrompt, spokenLine };
