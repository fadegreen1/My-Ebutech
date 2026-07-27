// utils/serviceCatalogueData.js
// Master Service Catalogue seed data — Service Category -> Service Group -> Specific Service
// Source: Organized_Service_Catalogue.docx (client-supplied master list).
// Used by utils/seed.js to populate the database so the Service Request Form
// and Admin Dashboard have real data out of the box. Safe to re-run (idempotent).

module.exports = [
  {
    name: 'Electrical Services',
    icon: '⚡',
    groups: [
      {
        name: 'Minor Electrical Repairs',
        services: [
          'Changing switches',
          'Changing sockets',
          'Replacing bulbs',
          'Ceiling rose replacement',
          'Fan repairs',
          'Doorbell installation',
          'Fuse replacement',
          'Tripping fault repairs',
        ],
      },
      {
        name: 'Standard Electrical Works',
        services: [
          'House wiring',
          'Office wiring',
          'Shop wiring',
          'Distribution board installation',
          'Conduit piping',
          'Surface wiring',
          'Earthing installation',
          'Electrical fault tracing',
        ],
      },
      {
        name: 'Professional Electrical Projects',
        services: [
          'Complete building wiring',
          'Industrial wiring',
          'Church wiring',
          'Hotel electrical installation',
          'Generator changeover installation',
          'Three-phase installation',
          'Electrical design and supervision',
          'Electrical maintenance contracts',
        ],
      },
    ],
  },
  {
    name: 'Solar Services',
    icon: '☀️',
    groups: [
      {
        name: 'Basic',
        services: [
          'Solar light installation',
          'Solar floodlight installation',
          'Solar troubleshooting',
        ],
      },
      {
        name: 'Standard',
        services: [
          'Inverter installation',
          'Battery installation',
          'Solar panel installation',
          'Solar maintenance',
        ],
      },
      {
        name: 'Advanced',
        services: [
          'Complete solar system setup',
          'Off-grid solar systems',
          'Commercial solar projects',
          'Solar upgrade and expansion',
        ],
      },
    ],
  },
  {
    name: 'CCTV & Security Systems',
    icon: '📷',
    groups: [
      {
        name: 'CCTV Installation',
        services: [
          'Home CCTV',
          'Office CCTV',
          'Hotel CCTV',
          'Church CCTV',
        ],
      },
      {
        name: 'Security Systems',
        services: [
          'Electric fence installation',
          'Alarm systems',
          'Motion sensors',
          'Access control systems',
          'Video intercom systems',
        ],
      },
    ],
  },
  {
    name: 'Air Conditioning Services',
    icon: '❄️',
    groups: [
      {
        name: 'Installation',
        services: [
          'Split unit',
          'Standing AC',
          'Cassette AC',
        ],
      },
      {
        name: 'Maintenance',
        services: [
          'AC servicing',
          'Gas refilling',
          'Troubleshooting',
          'Repairs',
        ],
      },
    ],
  },
  {
    name: 'Interior & Finishing Services',
    icon: '🎨',
    groups: [
      {
        name: 'General Services',
        services: [
          'Wallpaper installation',
          'TV wall design',
          'Floating shelf installation',
          'POP lighting installation',
          'Decorative lighting',
          'Painting services',
          'SPC flooring installation',
          'Tile installation',
          'POP ceiling installation',
          'Wall panel installation',
          'PVC ceiling installation',
          'Painting & finishing',
        ],
      },
    ],
  },
  {
    name: 'Furniture & Interior Services',
    icon: '🪵',
    groups: [
      {
        name: 'General Services',
        services: [
          'Furniture Maker',
          'Cabinet Maker',
          'Wardrobe Installer',
          'Floating Shelf Installer',
          'TV Console Installer',
          'Wallpaper Installer',
          'Curtain Installer',
        ],
      },
    ],
  },
  {
    name: 'Plumbing & Water Services',
    icon: '🚰',
    groups: [
      {
        name: 'General Services',
        services: [
          'Pipe installation',
          'Water tank installation',
          'Pump installation',
          'Bathroom plumbing',
          'Leak repairs',
          'Drainage maintenance',
          'Plumber',
          'Borehole Technician',
          'Water Treatment Technician',
          'Pump Installer',
        ],
      },
    ],
  },
  {
    name: 'Appliance Repair Services',
    icon: '🧰',
    groups: [
      {
        name: 'General Services',
        services: [
          'Washing machine repairs',
          'Dryer repairs',
          'Refrigerator repairs',
          'Freezer repairs',
          'Microwave repairs',
          'Water dispenser repairs',
          'Electric cooker repairs',
        ],
      },
    ],
  },
  {
    name: 'Fabrication & Construction Support',
    icon: '🔩',
    groups: [
      {
        name: 'General Services',
        services: [
          'Welding services',
          'Metal fabrication',
          'Security house repairs',
          'Door reinforcement',
          'Gate repairs',
          'Handrail fabrication',
        ],
      },
    ],
  },
  {
    name: 'Industrial Services',
    icon: '🏭',
    groups: [
      {
        name: 'General Services',
        services: [
          'Welder',
          'Fabricator',
          'Gas Plant Installer',
          'Industrial Electrician',
          'Industrial Maintenance Technician',
        ],
      },
    ],
  },
  {
    name: 'Oil & Gas Services',
    icon: '🛢️',
    groups: [
      {
        name: 'General Services',
        services: [
          'Pipeline Welder',
          'Pipe Fitter',
          'Pipe Fabricator',
          'Pipeline Inspector',
          'Rig Electrician',
          'Rig Mechanic',
          'Instrumentation Technician',
          'NDT Technician',
          'Scaffolder',
          'Rigger',
          'Safety Officer (HSE)',
          'Fire Watch Personnel',
        ],
      },
    ],
  },
  {
    name: 'Mechanical & Hydraulic Services',
    icon: '⚙️',
    groups: [
      {
        name: 'General Services',
        services: [
          'Hydraulic Technician',
          'Hydraulic Hose Fabrication',
          'Hydraulic System Repair',
          'Hydraulic Training & Consultancy',
          'Pneumatic Technician',
          'Mechanical Fitter',
          'Mechanical Maintenance Technician',
        ],
      },
    ],
  },
  {
    name: 'Industrial Electrical & Automation',
    icon: '🔌',
    groups: [
      {
        name: 'General Services',
        services: [
          'Control Panel Technician',
          'PLC Programmer',
          'Instrumentation Engineer',
          'Automation Technician',
          'Motor Rewinding Technician',
        ],
      },
    ],
  },
  {
    name: 'Marine Services',
    icon: '⚓',
    groups: [
      {
        name: 'General Services',
        services: [
          'Marine Electrician',
          'Marine Welder',
          'Boat Mechanic',
          'Marine Engineer',
          'Diver',
          'Deckhand',
        ],
      },
    ],
  },
  {
    name: 'Heavy Equipment Services',
    icon: '🚜',
    groups: [
      {
        name: 'General Services',
        services: [
          'Excavator Operator',
          'Bulldozer Operator',
          'Grader Operator',
          'Payloader Operator',
          'Crane Operator',
          'Forklift Operator',
          'Roller Operator',
          'Heavy Equipment Mechanic',
        ],
      },
    ],
  },
  {
    name: 'Cleaning Services',
    icon: '🧹',
    groups: [
      {
        name: 'Residential',
        services: [
          'Home cleaning',
          'Move-in cleaning',
          'Move-out cleaning',
        ],
      },
      {
        name: 'Commercial',
        services: [
          'Office cleaning',
          'Church cleaning',
          'Hotel cleaning',
        ],
      },
      {
        name: 'Specialized',
        services: [
          'Post-construction cleaning',
          'Deep cleaning',
          'Industrial cleaning',
        ],
      },
    ],
  },
  {
    name: 'Outdoor Services',
    icon: '🌳',
    groups: [
      {
        name: 'General Services',
        services: [
          'Gardener',
          'Landscaper',
          'Tree Cutter',
          'Fumigation Expert',
          'Pest Control Technician',
        ],
      },
    ],
  },
  {
    name: 'Security Services',
    icon: '🛡️',
    groups: [
      {
        name: 'General Services',
        services: [
          'Security Guard',
          'Gateman',
          'CCTV Monitoring Officer',
          'Patrol Officer',
        ],
      },
    ],
  },
  {
    name: 'Workforce Supply',
    icon: '👷',
    groups: [
      {
        name: 'Technical',
        services: [
          'Electricians',
          'Solar technicians',
          'CCTV installers',
          'AC technicians',
          'Plumbers',
          'Cleaners',
          'Welders',
          'Painters',
          'Carpenters',
          'POP installers',
        ],
      },
      {
        name: 'Drivers',
        services: [
          'Truck Driver',
          'Bulldozer Operator',
          'Caterpillar Operator',
          'Excavator Operator',
          'Forklift Operator',
          'Bus Driver',
          'Personal Driver',
          'Company Driver',
          'Delivery Driver',
          'Dispatch Rider',
        ],
      },
      {
        name: 'Construction',
        services: [
          'Mason',
          'Bricklayer',
          'Carpenter',
          'Roofer',
          'POP Installer',
          'Tiler',
          'Painter',
          'Iron Bender',
          'Scaffolding Worker',
        ],
      },
      {
        name: 'Hospitality',
        services: [
          'Chef',
          'Cook',
          'Baker',
          'Cleaner',
          'Housekeeper',
          'Laundry Attendant',
          'Steward',
          'Waiter/Waitress',
        ],
      },
      {
        name: 'Office',
        services: [
          'Record Officer',
          'Administrative Assistant',
          'Customer Care Representative',
          'Data Entry Officer',
          'Secretary',
        ],
      },
      {
        name: 'Security',
        services: [
          'Security personnel',
        ],
      },
      {
        name: 'Domestic & Home',
        services: [
          'Personal Chef',
          'Nanny / Babysitter',
          'Maid',
          'Housekeeper',
          'Domestic Assistant',
          'Elderly Caregiver',
          'Home Cleaner',
        ],
      },
    ],
  },
  {
    name: 'Specialized Technical Services',
    icon: '🧩',
    groups: [
      {
        name: 'General Services',
        services: [
          'Generator Installation & Repair',
          'Elevator/Lift Maintenance',
          'Fire Alarm Systems',
          'Access Control Systems',
          'Intercom Systems',
          'Smart Home Installation',
          'Network & Internet Installation',
        ],
      },
    ],
  },
  {
    name: 'Facility Management',
    icon: '🏢',
    groups: [
      {
        name: 'General Services',
        services: [
          'Building Maintenance',
          'Hotel Maintenance',
          'Church Maintenance',
          'Estate Maintenance',
          'Office Maintenance',
        ],
      },
    ],
  },
  {
    name: 'Training & Technical Courses',
    icon: '🎓',
    groups: [
      {
        name: 'General Services',
        services: [
          'Electrical Installation Training',
          'Solar Installation Training',
          'CCTV Installation Training',
          'AC Repair Training',
          'Welding Training',
          'Hydraulic Systems Training',
          'Industrial Safety Training',
          'Generator Repair Training',
        ],
      },
    ],
  },
];
