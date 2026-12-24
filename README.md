# radar

**[radar.scottmartin.net](https://radar.scottmartin.net)**

Weather radar you can fly through. It reads NOAA's raw NEXRAD scans in the browser, builds
the storms in 3D and lets you look at them from 100,000 ft down to the ground. There is no server.

It opens on a national map of the strongest rain at any height. Click a place to go there in 3D.

Near you, detail comes from the two closest radars, read piece by piece as the dish turns, so it is often
only a minute or two old. Farther out, to about 250 miles, storms come from NOAA's national 3D mosaic (MRMS),
thinned to 2 km cells. Both reload as you fly. Between scans, storms drift on at the speed measured from the last ones.

Your location stays on your device, though the files it fetches do reveal roughly where you are to NOAA's public
archives and to OpenFreeMap, which serves the ground map.

## Run it

    npm install
    npm run dev

`npm test` runs the tests. Phones share location, motion and the camera only with https pages, so to try it on one,
run `npm run phone` and open the https address it prints. The certificate is home-made, so accept the warning.

## Credits

Radar: NOAA NEXRAD and MRMS.

Ground map: [OpenFreeMap](https://openfreemap.org) [© OpenMapTiles](https://www.openmaptiles.org/) Data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
State outlines: [us-atlas](https://github.com/topojson/us-atlas).
Decoder: [nexrad-level-2-data](https://github.com/netbymatt/nexrad-level-2-data).

## Licence

[MIT](LICENSE). The map and radar data have their own terms, linked above.
