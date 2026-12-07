from flask import Flask, request, jsonify
import os
import requests
import json
import hashlib

import upstream
from suthra import suthra_bp


def _load_env_file(path):
    """Load simple KEY=VALUE lines without adding a dotenv dependency."""
    try:
        with open(path, encoding='utf-8') as handle:
            for raw in handle:
                line = raw.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, value = line.split('=', 1)
                key = key.strip()
                if key and key not in os.environ:
                    os.environ[key] = value.strip().strip('"').strip("'")
    except OSError:
        pass


_load_env_file(os.path.join(os.path.dirname(__file__), '.env'))

app = Flask(__name__)
app.register_blueprint(suthra_bp)


@app.route('/health', methods=['GET'])
def health():
    return jsonify({'status': 'ok'}), 200

ALLOWED_ORIGINS = {
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'https://vehicle-mileage.netlify.app',
}


@app.after_request
def add_cors_headers(response):
    origin = request.headers.get('Origin')
    if origin in ALLOWED_ORIGINS:
        response.headers['Access-Control-Allow-Origin'] = origin
        response.headers['Vary'] = 'Origin'
        response.headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
        response.headers['Access-Control-Allow-Headers'] = (
            'Authorization, Content-Type, X-Active-Office-Id, X-Active-Designation-Id'
        )
        response.headers['Access-Control-Max-Age'] = '600'
    return response


@app.route('/api/<path:path>', methods=['OPTIONS'])
def cors_preflight(path):
    return ('', 204)

TOKEN_URL = 'http://wmc.trackingworld.com.pk/api/generate-token'
STATUS_URL = 'http://wmc.trackingworld.com.pk/api/vehicle/getstatuscount'
VEHICLE_LIST_URL = 'http://wmc.trackingworld.com.pk/api/vehicle/getstatus'
VEHICLE_UNIT_LIST_URL = 'http://wmc.trackingworld.com.pk/api/vehicle/getlist'
VEHICLE_TYPE_LIST_URL = 'http://wmc.trackingworld.com.pk/api/vehicletype/getlist'
VEHICLE_HISTORY_URL = 'http://wmc.trackingworld.com.pk/api/vehicle/gethistory'
DISTANCE_PREVIEW_URL = 'http://wmc.trackingworld.com.pk/api/report/distance/preview'

VEHICLE_STATUS_COLUMNS = (
    'regNo',
    'region',
    'reportingDateTime',
    'location',
    'reportingStatus',
    'statusText',
    'batteryStatus',
    'wirringStatus',
)

DISTANCE_SUMMARY_COLUMNS = (
    's_No',
    'vehicleRegNumber',
    'vehType',
    'town',
    'mileage',
    'igONTime',
    'fuelAllocated',
)

def bearer_token():
    auth_header = request.headers.get('Authorization')
    if not auth_header or not auth_header.startswith('Bearer '):
        return None
    return auth_header.split(' ')[1]

def external_response(resp):
    try:
        return jsonify(resp.json()), resp.status_code
    except ValueError:
        return jsonify({'error': 'External API returned an invalid response'}), resp.status_code

@app.route('/api/generate-token', methods=['POST'])
def generate_token():
    payload = request.get_json(silent=True)
    if not payload or 'username' not in payload or 'password' not in payload:
        return jsonify({'error': 'username and password are required'}), 400

    headers = {'Content-Type': 'application/json'}
    try:
        resp = upstream.request('POST', TOKEN_URL, json=payload, headers=headers)
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, TOKEN_URL)
    return external_response(resp)

@app.route('/api/vehicle/getstatuscount', methods=['POST'])
def vehicle_getstatuscount():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    status_headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}'
    }

    body = request.get_json(silent=True)
    if body is None:
        body = {}

    try:
        resp = upstream.request(
            'POST', STATUS_URL, json=body, headers=status_headers, read_only=True
        )
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, STATUS_URL)
    return external_response(resp)

@app.route('/api/vehicle/getstatus', methods=['POST'])
def vehicle_getstatus():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    status_headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}'
    }

    body = request.get_json(silent=True)
    if body is None:
        body = {}

    key = upstream.cache_key('vehicle/getstatus', token, body)
    cached = upstream.cache_get(key)
    if cached is not None:
        return jsonify(cached), 200

    try:
        resp = upstream.request(
            'POST', VEHICLE_LIST_URL, json=body, headers=status_headers, read_only=True
        )
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, VEHICLE_LIST_URL)
    if resp.status_code != 200:
        return external_response(resp)

    try:
        payload = resp.json()
    except ValueError:
        return jsonify({'error': 'External API returned an invalid response'}), resp.status_code

    data = payload.get('data') or {}
    vehicles = data.get('vehicleStatuses') or []
    extracted = [
        {column: vehicle.get(column) for column in VEHICLE_STATUS_COLUMNS}
        for vehicle in vehicles
    ]

    result = {
        'succeeded': payload.get('succeeded'),
        'counts': data.get('vehicleStatusesCount'),
        'vehicles': extracted,
    }
    upstream.cache_set(key, result)
    return jsonify(result), resp.status_code

@app.route('/api/vehicle/getlist', methods=['POST'])
def vehicle_getlist():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    status_headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}'
    }

    body = request.get_json(silent=True)
    if body is None:
        body = {}

    key = upstream.cache_key('vehicle/getlist', token, body)
    cached = upstream.cache_get(key)
    if cached is not None:
        return jsonify(cached), 200

    try:
        resp = upstream.request(
            'POST',
            VEHICLE_UNIT_LIST_URL,
            json=body,
            headers=status_headers,
            read_only=True,
        )
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, VEHICLE_UNIT_LIST_URL)
    if resp.status_code != 200:
        return external_response(resp)

    try:
        payload = resp.json()
    except ValueError:
        return jsonify({'error': 'External API returned an invalid response'}), resp.status_code

    upstream.cache_set(key, payload)
    return jsonify(payload), resp.status_code

@app.route('/api/vehicle/gethistory', methods=['POST'])
def vehicle_gethistory():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    body = request.get_json(silent=True) or {}

    unit_id = body.get('unitID')
    if unit_id is None or str(unit_id).strip() == '':
        return jsonify({'error': 'unitID is required'}), 400
    if not body.get('fromDateTime') or not body.get('toDateTime'):
        return jsonify({'error': 'fromDateTime and toDateTime are required'}), 400

    forwarded = dict(body, unitID=str(unit_id))

    status_headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}'
    }

    try:
        resp = upstream.request(
            'POST',
            VEHICLE_HISTORY_URL,
            json=forwarded,
            headers=status_headers,
            read_only=True,
        )
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, VEHICLE_HISTORY_URL)
    if resp.status_code != 200:
        return external_response(resp)

    try:
        payload = resp.json()
    except ValueError:
        return jsonify({'error': 'External API returned an invalid response'}), resp.status_code

    succeeded = None
    points = payload if isinstance(payload, list) else payload.get('data')

    if isinstance(points, dict):
        for key in ('vehicleHistory', 'history', 'points', 'items'):
            if isinstance(points.get(key), list):
                points = points[key]
                break
        else:
            points = []

    if not isinstance(payload, list):
        succeeded = payload.get('succeeded')

    if not isinstance(points, list):
        points = []

    return jsonify({
        'succeeded': succeeded,
        'count': len(points),
        'points': points,
    }), resp.status_code

@app.route('/api/vehicletype/getlist', methods=['GET'])
def vehicle_type_getlist():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    headers = {'Authorization': f'Bearer {token}'}
    try:
        resp = upstream.request('GET', VEHICLE_TYPE_LIST_URL, headers=headers)
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, VEHICLE_TYPE_LIST_URL)
    return external_response(resp)

@app.route('/api/report/distance/preview', methods=['POST'])
def report_distance_preview():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    body = request.get_json(silent=True) or {}

    unit_ids = body.get('UnitIDs')
    if not isinstance(unit_ids, list) or not unit_ids:
        return jsonify({'error': 'UnitIDs is required and must be a non-empty list'}), 400
    unit_ids = [str(unit_id) for unit_id in unit_ids]

    if not body.get('FromDate') or not body.get('ToDate'):
        return jsonify({'error': 'FromDate and ToDate are required'}), 400

    forwarded = dict(body, UnitIDs=unit_ids)

    status_headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}'
    }

    try:
        resp = upstream.request(
            'POST',
            DISTANCE_PREVIEW_URL,
            json=forwarded,
            headers=status_headers,
            read_only=True,
        )
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, DISTANCE_PREVIEW_URL)
    if resp.status_code != 200:
        return external_response(resp)

    try:
        payload = resp.json()
    except ValueError:
        return jsonify({'error': 'External API returned an invalid response'}), resp.status_code

    data = payload.get('data') or {}
    summary = data.get('summary') or []
    extracted = [
        {column: row.get(column) for column in DISTANCE_SUMMARY_COLUMNS}
        for row in summary
    ]

    return jsonify({
        'succeeded': payload.get('succeeded'),
        'summary': extracted,
    }), resp.status_code

@app.route('/api/mileage/fingerprint', methods=['POST'])
def mileage_fingerprint():
    token = bearer_token()
    if token is None:
        return jsonify({'error': 'Missing or invalid Authorization header'}), 401

    body = request.get_json(silent=True) or {}

    unit_ids = body.get('UnitIDs')
    if not isinstance(unit_ids, list) or not unit_ids:
        return jsonify({'error': 'UnitIDs is required and must be a non-empty list'}), 400
    unit_ids = [str(unit_id) for unit_id in unit_ids]

    if not body.get('FromDate') or not body.get('ToDate'):
        return jsonify({'error': 'FromDate and ToDate are required'}), 400

    status_headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}'
    }

    try:
        resp = upstream.request(
            'POST',
            DISTANCE_PREVIEW_URL,
            json=body,
            headers=status_headers,
            read_only=True,
        )
    except (requests.Timeout, requests.ConnectionError) as exc:
        return upstream.error_response(exc, DISTANCE_PREVIEW_URL)
    if resp.status_code != 200:
        return jsonify({'error': 'External API error'}), resp.status_code

    try:
        payload = resp.json()
    except ValueError:
        return jsonify({'error': 'External API returned an invalid response'}), resp.status_code

    summary = (payload.get('data') or {}).get('summary') or []
    parts = sorted(
        f"{row.get('vehicleRegNumber', '')}:{row.get('mileage', '')}:{row.get('igONTime', '')}"
        for row in summary
    )
    raw = '|'.join(parts)
    fingerprint = hashlib.sha256(raw.encode()).hexdigest()[:16]

    trimmed = [
        {
            'vehicleRegNumber': row.get('vehicleRegNumber'),
            'mileage': row.get('mileage'),
            'igONTime': row.get('igONTime'),
            'vehType': row.get('vehType'),
        }
        for row in summary
    ]

    return jsonify({
        'fingerprint': fingerprint,
        'count': len(summary),
        'summary': trimmed,
    })

if __name__ == '__main__':
    app.run(
        host='0.0.0.0',
        port=int(os.environ.get('PORT', 5000)),
        debug=os.environ.get('FLASK_DEBUG') == '1',
    )