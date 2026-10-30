// utils/segmentRules.js
// Per-audience rules for the Book a Service form.
//  - categories: which service categories the form shows.
//  - groups: for a category with many groups, restrict to these groups
//    (used for Workforce Supply, whose groups map to audiences). Categories
//    not listed here keep all their groups (services are still filtered by
//    utils/serviceFilter.js).
// The main / generic form (segment "general") has no entry and shows everything.

module.exports = {
  residential: {
    categories: [
      'Electrical Services',
      'Air Conditioning Services',
      'Plumbing & Water Services',
      'Cleaning Services',
      'Interior & Finishing Services',
      'Furniture & Interior Services',
      'Solar Services',
      'Appliance Repair Services',
      'CCTV & Security Systems',
      'Security Services',
      'Outdoor Services',
      'Workforce Supply',
    ],
    groups: {
      'Workforce Supply': ['Domestic & Home', 'Hospitality', 'Drivers'],
    },
  },
  commercial: {
    categories: [
      'Electrical Services',
      'Interior & Finishing Services',
      'Air Conditioning Services',
      'Plumbing & Water Services',
      'Cleaning Services',
      'CCTV & Security Systems',
      'Security Services',
      'Specialized Technical Services',
      'Facility Management',
      'Solar Services',
      'Furniture & Interior Services',
      'Appliance Repair Services',
      'Fabrication & Construction Support',
      'Outdoor Services',
      'Workforce Supply',
    ],
    groups: {
      'Workforce Supply': ['Hospitality', 'Office', 'Drivers', 'Security', 'Technical'],
    },
  },
  institutions: {
    categories: [
      'Electrical Services',
      'Solar Services',
      'CCTV & Security Systems',
      'Security Services',
      'Plumbing & Water Services',
      'Cleaning Services',
      'Facility Management',
      'Air Conditioning Services',
      'Interior & Finishing Services',
      'Fabrication & Construction Support',
      'Specialized Technical Services',
      'Appliance Repair Services',
      'Outdoor Services',
      'Workforce Supply',
    ],
    groups: {
      'Workforce Supply': ['Office', 'Security', 'Hospitality', 'Domestic & Home'],
    },
  },
};
