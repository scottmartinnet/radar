# radar

Weather radar you can fly through. It reads NOAA's raw NEXRAD scans in the browser, builds
the storms in 3D and lets you look at them from 100,000 ft down to the ground. There is no server.

Live scans come straight from NOAA's public archive, for your location or any radar station, and
update as new ones arrive (every 4-10 minutes). Your location stays on your device, though the
stations it fetches do reveal roughly where you are to the archive.

It opens on a national map of the strongest rain at any height. Click a place to go there in 3D.

Near you, detail comes from the two closest radars. Farther out, to about 250 miles, storms come from
NOAA's national 3D mosaic (MRMS), thinned to 2 km cells. Both reload as you fly.

The demo is a storm near Columbus, Ohio, on 17 August 2024, which can also be laid over a photo
taken at the same moment.

## Run it

    npm install
    npm run dev

`npm test` runs the tests. Browsers only share your location with https pages or localhost.

## Credits

Radar: NOAA NEXRAD and MRMS. Photo: [EF5, Wikimedia Commons, CC0](https://commons.wikimedia.org/wiki/File:Cumulonimbus_cloud_in_Columbus,_OH.jpg).
State outlines: [us-atlas](https://github.com/topojson/us-atlas).
Decoder: [nexrad-level-2-data](https://github.com/netbymatt/nexrad-level-2-data).
