// utils/serviceCatalogueData.js
// Master Service Catalogue seed data — Service Category -> Specific Service (2 levels).
// The former middle "Service Group" layer was removed: the booking form and admin
// both present Category -> Service directly. Used by utils/seed.js and the admin
// "Update Catalogue" sync to (re)build the live catalogue. Safe to re-run (idempotent).
module.exports = [
  {
    name: "Electrical Services",
    icon: "⚡",
    services: [
      "Changing switches",
      "Changing sockets",
      "Replacing bulbs",
      "Ceiling rose replacement",
      "Fan repairs",
      "Doorbell installation",
      "Fuse replacement",
      "Tripping fault repairs",
      "Full wiring / rewiring",
      "Distribution board installation",
      "Conduit piping",
      "Surface wiring",
      "Earthing installation",
      "Electrical fault tracing",
      "Complete building wiring",
      "Generator changeover installation",
      "Three-phase installation",
      "Electrical design and supervision",
      "Electrical maintenance contracts",
    ],
  },
  {
    name: "Solar Services",
    icon: "☀️",
    services: [
      "Solar light installation",
      "Solar floodlight installation",
      "Solar troubleshooting",
      "Inverter installation",
      "Battery installation",
      "Solar panel installation",
      "Solar maintenance",
      "Complete solar system setup",
      "Off-grid solar systems",
      "Large-scale solar projects",
      "Solar upgrade and expansion",
    ],
  },
  {
    name: "CCTV & Security Systems",
    icon: "📷",
    services: [
      "CCTV installation",
      "CCTV upgrade & expansion",
      "CCTV repair & maintenance",
      "Electric fence installation",
      "Alarm systems",
      "Motion sensors",
      "Access control systems",
      "Video intercom systems",
    ],
  },
  {
    name: "Air Conditioning Services",
    icon: "❄️",
    services: [
      "Split unit",
      "Standing AC",
      "Cassette AC",
      "AC servicing",
      "Gas refilling",
      "Troubleshooting",
      "Repairs",
    ],
  },
  {
    name: "Interior & Finishing Services",
    icon: "🎨",
    services: [
      "Wallpaper installation",
      "TV wall design",
      "Floating shelf installation",
      "POP lighting installation",
      "Decorative lighting",
      "Painting services",
      "SPC flooring installation",
      "Tile installation",
      "POP ceiling installation",
      "Wall panel installation",
      "PVC ceiling installation",
      "Painting & finishing",
    ],
  },
  {
    name: "Furniture & Interior Services",
    icon: "🪵",
    services: [
      "Furniture Maker",
      "Cabinet Maker",
      "Wardrobe Installer",
      "Floating Shelf Installer",
      "TV Console Installer",
      "Wallpaper Installer",
      "Curtain Installer",
    ],
  },
  {
    name: "Plumbing & Water Services",
    icon: "🚰",
    services: [
      "Pipe installation",
      "Water tank installation",
      "Pump installation",
      "Bathroom plumbing",
      "Leak repairs",
      "Drainage maintenance",
      "Plumber",
      "Borehole Technician",
      "Water Treatment Technician",
      "Pump Installer",
    ],
  },
  {
    name: "Appliance Repair Services",
    icon: "🧰",
    services: [
      "Washing machine repairs",
      "Dryer repairs",
      "Refrigerator repairs",
      "Freezer repairs",
      "Microwave repairs",
      "Water dispenser repairs",
      "Electric cooker repairs",
    ],
  },
  {
    name: "Fabrication & Construction Support",
    icon: "🔩",
    services: [
      "Welding services",
      "Metal fabrication",
      "Security door repairs",
      "Door reinforcement",
      "Gate repairs",
      "Handrail fabrication",
    ],
  },
  {
    name: "Industrial Services",
    icon: "🏭",
    services: [
      "Welder",
      "Fabricator",
      "Gas Plant Installer",
      "Industrial Electrician",
      "Industrial Maintenance Technician",
    ],
  },
  {
    name: "Oil & Gas Services",
    icon: "🛢️",
    services: [
      "Pipeline Welder",
      "Pipe Fitter",
      "Pipe Fabricator",
      "Pipeline Inspector",
      "Rig Electrician",
      "Rig Mechanic",
      "Instrumentation Technician",
      "NDT Technician",
      "Scaffolder",
      "Rigger",
      "Safety Officer (HSE)",
      "Fire Watch Personnel",
    ],
  },
  {
    name: "Mechanical & Hydraulic Services",
    icon: "⚙️",
    services: [
      "Hydraulic Technician",
      "Hydraulic Hose Fabrication",
      "Hydraulic System Repair",
      "Hydraulic Training & Consultancy",
      "Pneumatic Technician",
      "Mechanical Fitter",
      "Mechanical Maintenance Technician",
    ],
  },
  {
    name: "Industrial Electrical & Automation",
    icon: "🔌",
    services: [
      "Control Panel Technician",
      "PLC Programmer",
      "Instrumentation Engineer",
      "Automation Technician",
      "Motor Rewinding Technician",
    ],
  },
  {
    name: "Marine Services",
    icon: "⚓",
    services: [
      "Marine Electrician",
      "Marine Welder",
      "Boat Mechanic",
      "Marine Engineer",
      "Diver",
      "Deckhand",
    ],
  },
  {
    name: "Heavy Equipment Services",
    icon: "🚜",
    services: [
      "Excavator Operator",
      "Bulldozer Operator",
      "Grader Operator",
      "Payloader Operator",
      "Crane Operator",
      "Forklift Operator",
      "Roller Operator",
      "Heavy Equipment Mechanic",
    ],
  },
  {
    name: "Cleaning Services",
    icon: "🧹",
    services: [
      "General cleaning",
      "Deep cleaning",
      "Move-in / move-out cleaning",
      "Post-construction cleaning",
      "Upholstery & carpet cleaning",
      "Water tank cleaning",
    ],
  },
  {
    name: "Outdoor Services",
    icon: "🌳",
    services: [
      "Gardener",
      "Landscaper",
      "Tree Cutter",
      "Fumigation Expert",
      "Pest Control Technician",
    ],
  },
  {
    name: "Security Services",
    icon: "🛡️",
    services: [
      "Security Guard",
      "Gateman",
      "CCTV Monitoring Officer",
      "Patrol Officer",
    ],
  },
  {
    name: "Workforce Supply",
    icon: "👷",
    services: [
      "Electricians",
      "Solar technicians",
      "CCTV installers",
      "AC technicians",
      "Plumbers",
      "Cleaners",
      "Welders",
      "Painters",
      "Carpenters",
      "POP installers",
      "Truck Driver",
      "Bulldozer Operator",
      "Caterpillar Operator",
      "Excavator Operator",
      "Forklift Operator",
      "Bus Driver",
      "Personal Driver",
      "Company Driver",
      "Delivery Driver",
      "Dispatch Rider",
      "Mason",
      "Bricklayer",
      "Carpenter",
      "Roofer",
      "POP Installer",
      "Tiler",
      "Painter",
      "Iron Bender",
      "Scaffolding Worker",
      "Chef",
      "Cook",
      "Baker",
      "Cleaner",
      "Housekeeper",
      "Laundry Attendant",
      "Steward",
      "Waiter/Waitress",
      "Record Officer",
      "Administrative Assistant",
      "Customer Care Representative",
      "Data Entry Officer",
      "Secretary",
      "Security personnel",
      "Personal Chef",
      "Nanny / Babysitter",
      "Maid",
      "Domestic Assistant",
      "Elderly Caregiver",
      "Domestic Cleaner",
    ],
  },
  {
    name: "Specialized Technical Services",
    icon: "🧩",
    services: [
      "Generator Installation & Repair",
      "Elevator/Lift Maintenance",
      "Fire Alarm Systems",
      "Access Control Systems",
      "Intercom Systems",
      "Smart automation systems",
      "Network & Internet Installation",
    ],
  },
  {
    name: "Facility Management",
    icon: "🏢",
    services: [
      "Building maintenance",
      "Preventive maintenance",
      "Facility management contract",
      "General repairs & upkeep",
    ],
  },
  /* ── WEB DEVELOPMENT ───────────────────────────────────────────────────────
     Added because it was missing, and the absence was the whole bug. The five
     software roles have been seeded in utils/ensureProfessions.js for months
     with `categories: ['Web Development']` — pointing at a category that did
     not exist. So somebody could apply as a UI/UX Designer, be approved, and no
     client could ever book one. "UX/UI doesn't show up in the app" was correct:
     there was nothing to show.

     `deliveryMode: 'remote'` so the lifecycle skips the journey — there is no
     door for anybody to arrive at (utils/deliveryMode.js).

     `allowsMultipleProfessions` is set HERE AND NOWHERE ELSE. See
     utils/professionGraph.js: inside this category several professions really
     are the same trade, and outside it they are not. A solar engineer is not an
     AC technician.

     The service names deliberately line up with the profession names so the
     specialty lookup has something to match on. "SEO" is the exception and it
     is why `SEO Specialist` was added to the profession seed in the same
     commit: a bookable service with no profession to apply under recreates the
     exact bug this entry fixes. */
  {
    name: "Web Development",
    icon: "💻",
    deliveryMode: "remote",
    allowsMultipleProfessions: true,
    /* ONE SERVICE PER BOOKING, and this is the only category like it.
       A backend developer is a backend developer — they often cannot do the
       frontend, so "backend and frontend and UI/UX" is not one job somebody
       takes, it is three engagements. Bundling them would assign one person
       work they cannot deliver. Everywhere else five is right: an electrician
       really does change switches, replace sockets and rewire a building in
       one visit.

       Note this is the OPPOSITE exception to `allowsMultipleProfessions`
       above, and both are correct: several professions are one TRADE here
       (a Full Stack Developer answers a Frontend search), and one booking is
       one piece of WORK. Different axes. */
    maxServicesPerBooking: 1,
    services: [
      "UI/UX Design",
      "Frontend",
      "Backend",
      "Full Stack",
      "Mobile App",
      "SEO",
    ],
  },
  {
    name: "Training & Technical Courses",
    icon: "🎓",
    services: [
      "Electrical Installation Training",
      "Solar Installation Training",
      "CCTV Installation Training",
      "AC Repair Training",
      "Welding Training",
      "Hydraulic Systems Training",
      "Industrial Safety Training",
      "Generator Repair Training",
    ],
  },
];
